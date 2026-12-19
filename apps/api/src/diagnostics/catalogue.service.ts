import { Injectable } from '@nestjs/common';
import { Prisma } from '@lumio/db';
import type {
  CatalogueQuery,
  LabPackageInput,
  LabPackageUpdateInput,
  LabParameterInput,
  LabTestInput,
  LabTestUpdateInput,
  RadiologyServiceInput,
  RadiologyServiceUpdateInput,
} from '@lumio/validation';
import { AuditService } from '../audit/audit.service';
import { Errors } from '../common/http/app-exception';
import { PrismaService } from '../common/prisma/prisma.service';
import { clinicalEvent } from '../clinical/events';
import { num, requireAny, type ClinicalCtx, type Tx } from '../clinical/context';

export const TEST_INCLUDE = {
  parameters: { orderBy: [{ sortOrder: 'asc' }, { name: 'asc' }], include: { ranges: true } },
} satisfies Prisma.LabTestInclude;
type TestRow = Prisma.LabTestGetPayload<{ include: typeof TEST_INCLUDE }>;

export const toRangeView = (r: TestRow['parameters'][number]['ranges'][number]) => ({
  id: r.id,
  sex: r.sex,
  ageMinYears: r.ageMinYears,
  ageMaxYears: r.ageMaxYears,
  low: num(r.low),
  high: num(r.high),
  criticalLow: num(r.criticalLow),
  criticalHigh: num(r.criticalHigh),
  text: r.text,
});

export function toTestView(t: TestRow, includeInactiveParams = false) {
  return {
    id: t.id,
    code: t.code,
    name: t.name,
    category: t.category,
    specimenType: t.specimenType,
    price: Number(t.price),
    turnaroundHours: t.turnaroundHours,
    instructions: t.instructions,
    isActive: t.isActive,
    parameters: t.parameters
      .filter((p) => includeInactiveParams || p.isActive)
      .map((p) => ({
        id: p.id,
        code: p.code,
        name: p.name,
        unit: p.unit,
        valueType: p.valueType,
        options: p.options,
        normalOptions: p.normalOptions,
        decimals: p.decimals,
        sortOrder: p.sortOrder,
        isActive: p.isActive,
        ranges: p.ranges.map(toRangeView),
      })),
  };
}

const rangeData = (r: LabParameterInput['ranges'][number]) => ({
  sex: r.sex ?? null,
  ageMinYears: r.ageMinYears ?? null,
  ageMaxYears: r.ageMaxYears ?? null,
  low: r.low ?? null,
  high: r.high ?? null,
  criticalLow: r.criticalLow ?? null,
  criticalHigh: r.criticalHigh ?? null,
  text: r.text ?? null,
});

const isUnique = (e: unknown) => e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002';

/** Per-hospital catalogues. Prices here never change existing orders (they keep snapshots). */
@Injectable()
export class CatalogueService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
  ) {}

  // ───────────── Lab tests ─────────────

  async listTests(ctx: ClinicalCtx, q: CatalogueQuery) {
    requireAny(ctx, 'investigation.order', 'lab.order.read', 'lab.catalogue.manage');
    const showInactive = q.includeInactive && ctx.scope.permissions.has('lab.catalogue.manage');
    const rows = await this.prisma.labTest.findMany({
      where: {
        hospitalId: ctx.scope.hospitalId,
        ...(showInactive ? {} : { isActive: true }),
        ...(q.q ? { OR: [{ name: { contains: q.q, mode: 'insensitive' } }, { code: { contains: q.q, mode: 'insensitive' } }, { category: { contains: q.q, mode: 'insensitive' } }] } : {}),
      },
      include: TEST_INCLUDE,
      orderBy: [{ category: 'asc' }, { name: 'asc' }],
    });
    return rows.map((t) => toTestView(t, showInactive));
  }

  async createTest(ctx: ClinicalCtx, input: LabTestInput) {
    try {
      return await this.prisma.$transaction(async (tx) => {
        const t = await tx.labTest.create({
          data: {
            hospitalId: ctx.scope.hospitalId,
            code: input.code,
            name: input.name,
            category: input.category,
            specimenType: input.specimenType,
            price: input.price,
            turnaroundHours: input.turnaroundHours,
            instructions: input.instructions ?? null,
          },
        });
        await this.writeParameters(tx, t.id, input.parameters);
        await clinicalEvent(this.audit, tx, ctx, 'lab.test.created', 'LabTest', t.id, { code: t.code, price: input.price });
        return toTestView(await tx.labTest.findUniqueOrThrow({ where: { id: t.id }, include: TEST_INCLUDE }));
      });
    } catch (e) {
      if (isUnique(e)) throw Errors.conflict('A test with this code already exists', 'CODE_TAKEN');
      throw e;
    }
  }

  async updateTest(ctx: ClinicalCtx, id: string, input: LabTestUpdateInput) {
    return this.prisma.$transaction(async (tx) => {
      const t = await tx.labTest.findFirst({ where: { id, hospitalId: ctx.scope.hospitalId } });
      if (!t) throw Errors.notFound('Lab test');
      await tx.labTest.update({
        where: { id },
        data: {
          name: input.name,
          category: input.category,
          specimenType: input.specimenType,
          price: input.price,
          turnaroundHours: input.turnaroundHours,
          instructions: input.instructions,
          isActive: input.isActive,
        },
      });
      if (input.parameters) await this.writeParameters(tx, id, input.parameters);
      await clinicalEvent(this.audit, tx, ctx, 'lab.test.updated', 'LabTest', id, {
        code: t.code,
        priceFrom: Number(t.price),
        priceTo: input.price ?? Number(t.price),
        parametersReplaced: Boolean(input.parameters),
        isActive: input.isActive ?? t.isActive,
      });
      return toTestView(await tx.labTest.findUniqueOrThrow({ where: { id }, include: TEST_INCLUDE }), true);
    });
  }

  /**
   * Upserts parameters by code. Parameters left out are deactivated, never deleted, because
   * earlier results point at them. Ranges are replaced; results keep their own range snapshot.
   */
  private async writeParameters(tx: Tx, testId: string, params: LabParameterInput[]) {
    const existing = await tx.labParameter.findMany({ where: { testId } });
    const byCode = new Map(existing.map((p) => [p.code, p]));
    for (const [i, p] of params.entries()) {
      const data = { name: p.name, unit: p.unit ?? null, valueType: p.valueType, options: p.options, normalOptions: p.normalOptions, decimals: p.decimals, sortOrder: i, isActive: true };
      const prev = byCode.get(p.code);
      const row = prev ? await tx.labParameter.update({ where: { id: prev.id }, data }) : await tx.labParameter.create({ data: { ...data, testId, code: p.code } });
      await tx.labReferenceRange.deleteMany({ where: { parameterId: row.id } });
      if (p.ranges.length) await tx.labReferenceRange.createMany({ data: p.ranges.map((r) => ({ ...rangeData(r), parameterId: row.id })) });
    }
    const keep = new Set(params.map((p) => p.code));
    const drop = existing.filter((p) => !keep.has(p.code)).map((p) => p.id);
    if (drop.length) await tx.labParameter.updateMany({ where: { id: { in: drop } }, data: { isActive: false } });
  }

  // ───────────── Lab packages ─────────────

  async listPackages(ctx: ClinicalCtx, q: CatalogueQuery) {
    requireAny(ctx, 'investigation.order', 'lab.order.read', 'lab.catalogue.manage');
    const showInactive = q.includeInactive && ctx.scope.permissions.has('lab.catalogue.manage');
    const rows = await this.prisma.labPackage.findMany({
      where: { hospitalId: ctx.scope.hospitalId, ...(showInactive ? {} : { isActive: true }) },
      include: { items: { include: { test: { select: { id: true, code: true, name: true, price: true, isActive: true } } } } },
      orderBy: { name: 'asc' },
    });
    return rows.map((p) => ({
      id: p.id,
      code: p.code,
      name: p.name,
      price: Number(p.price),
      isActive: p.isActive,
      listPrice: p.items.reduce((s, i) => s + Number(i.test.price), 0),
      tests: p.items.map((i) => ({ id: i.test.id, code: i.test.code, name: i.test.name, isActive: i.test.isActive })),
    }));
  }

  private async assertTests(tx: Tx, hospitalId: string, testIds: string[]) {
    const unique = [...new Set(testIds)];
    if (unique.length !== testIds.length) throw Errors.badRequest('A test appears twice in the package', 'DUPLICATE_TEST');
    const found = await tx.labTest.count({ where: { id: { in: unique }, hospitalId, isActive: true } });
    if (found !== unique.length) throw Errors.badRequest('Some tests are not in this hospital’s active catalogue', 'TEST_NOT_AVAILABLE');
  }

  async createPackage(ctx: ClinicalCtx, input: LabPackageInput) {
    try {
      return await this.prisma.$transaction(async (tx) => {
        await this.assertTests(tx, ctx.scope.hospitalId, input.testIds);
        const p = await tx.labPackage.create({
          data: { hospitalId: ctx.scope.hospitalId, code: input.code, name: input.name, price: input.price, items: { create: input.testIds.map((testId) => ({ testId })) } },
        });
        await clinicalEvent(this.audit, tx, ctx, 'lab.package.created', 'LabPackage', p.id, { code: p.code, price: input.price, tests: input.testIds.length });
        return { id: p.id, code: p.code, name: p.name, price: Number(p.price), isActive: p.isActive };
      });
    } catch (e) {
      if (isUnique(e)) throw Errors.conflict('A package with this code already exists', 'CODE_TAKEN');
      throw e;
    }
  }

  async updatePackage(ctx: ClinicalCtx, id: string, input: LabPackageUpdateInput) {
    return this.prisma.$transaction(async (tx) => {
      const p = await tx.labPackage.findFirst({ where: { id, hospitalId: ctx.scope.hospitalId } });
      if (!p) throw Errors.notFound('Lab package');
      if (input.testIds) {
        await this.assertTests(tx, ctx.scope.hospitalId, input.testIds);
        await tx.labPackageItem.deleteMany({ where: { packageId: id } });
        await tx.labPackageItem.createMany({ data: input.testIds.map((testId) => ({ packageId: id, testId })) });
      }
      const u = await tx.labPackage.update({ where: { id }, data: { name: input.name, price: input.price, isActive: input.isActive } });
      await clinicalEvent(this.audit, tx, ctx, 'lab.package.updated', 'LabPackage', id, { priceFrom: Number(p.price), priceTo: Number(u.price), isActive: u.isActive });
      return { id: u.id, code: u.code, name: u.name, price: Number(u.price), isActive: u.isActive };
    });
  }

  // ───────────── Radiology services ─────────────

  async listServices(ctx: ClinicalCtx, q: CatalogueQuery) {
    requireAny(ctx, 'investigation.order', 'radiology.order.read', 'radiology.catalogue.manage');
    const showInactive = q.includeInactive && ctx.scope.permissions.has('radiology.catalogue.manage');
    const rows = await this.prisma.radiologyService.findMany({
      where: {
        hospitalId: ctx.scope.hospitalId,
        ...(showInactive ? {} : { isActive: true }),
        ...(q.q ? { OR: [{ name: { contains: q.q, mode: 'insensitive' } }, { code: { contains: q.q, mode: 'insensitive' } }] } : {}),
      },
      orderBy: [{ modality: 'asc' }, { name: 'asc' }],
    });
    return rows.map(toServiceView);
  }

  async createService(ctx: ClinicalCtx, input: RadiologyServiceInput) {
    try {
      return await this.prisma.$transaction(async (tx) => {
        const s = await tx.radiologyService.create({
          data: {
            hospitalId: ctx.scope.hospitalId,
            code: input.code,
            name: input.name,
            modality: input.modality,
            bodyPart: input.bodyPart ?? null,
            price: input.price,
            durationMinutes: input.durationMinutes,
            preparationInstructions: input.preparationInstructions ?? null,
          },
        });
        await clinicalEvent(this.audit, tx, ctx, 'radiology.service.created', 'RadiologyService', s.id, { code: s.code, price: input.price });
        return toServiceView(s);
      });
    } catch (e) {
      if (isUnique(e)) throw Errors.conflict('A service with this code already exists', 'CODE_TAKEN');
      throw e;
    }
  }

  async updateService(ctx: ClinicalCtx, id: string, input: RadiologyServiceUpdateInput) {
    return this.prisma.$transaction(async (tx) => {
      const s = await tx.radiologyService.findFirst({ where: { id, hospitalId: ctx.scope.hospitalId } });
      if (!s) throw Errors.notFound('Radiology service');
      const u = await tx.radiologyService.update({ where: { id }, data: input });
      await clinicalEvent(this.audit, tx, ctx, 'radiology.service.updated', 'RadiologyService', id, { priceFrom: Number(s.price), priceTo: Number(u.price), isActive: u.isActive });
      return toServiceView(u);
    });
  }
}

export const toServiceView = (s: Prisma.RadiologyServiceGetPayload<object>) => ({
  id: s.id,
  code: s.code,
  name: s.name,
  modality: s.modality,
  bodyPart: s.bodyPart,
  price: Number(s.price),
  durationMinutes: s.durationMinutes,
  preparationInstructions: s.preparationInstructions,
  isActive: s.isActive,
});
