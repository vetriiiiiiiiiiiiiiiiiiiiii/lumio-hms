import { Injectable } from '@nestjs/common';
import { nextReadableId, Prisma } from '@lumio/db';
import type {
  AcknowledgeInput,
  CollectSampleInput,
  CorrectionInput,
  InvestigationCancelInput,
  LabOrderInput,
  LabResultEntryInput,
  LabSendBackInput,
  LabVerifyInput,
  LabWorklistQuery,
  RejectSampleInput,
} from '@lumio/validation';
import { AuditService } from '../audit/audit.service';
import { Errors } from '../common/http/app-exception';
import { PrismaService } from '../common/prisma/prisma.service';
import { CareAccessService } from '../clinical/care-access.service';
import { has, num, requireAny, requireStaff, type ClinicalCtx, type Tx } from '../clinical/context';
import { clinicalEvent } from '../clinical/events';
import { localDate, zonedToUtc } from '../scheduling/time';
import { TEST_INCLUDE } from './catalogue.service';
import { ageInYears, allocatePackagePrice, byPriorityThenAge, evaluate, isAbnormal, isCritical, pickRange, rangeText, type RangeLike, type Sex } from './lab-logic';

const PERSON = { select: { id: true, user: { select: { fullName: true } } } } as const;

export const ORDER_INCLUDE = {
  patient: { select: { id: true, globalPatientId: true, fullName: true, dateOfBirth: true, gender: true, status: true } },
  orderedBy: PERSON,
  reviewedBy: PERSON,
  visit: { select: { id: true, visitNumber: true, status: true } },
  report: { select: { reportNumber: true, createdAt: true } },
  samples: { orderBy: { collectedAt: 'asc' }, include: { collectedBy: PERSON, receivedBy: PERSON, rejectedBy: PERSON } },
  items: {
    orderBy: { createdAt: 'asc' },
    include: {
      test: { include: TEST_INCLUDE },
      package: { select: { id: true, code: true, name: true } },
      results: { include: { enteredBy: PERSON } },
      verifications: { orderBy: { createdAt: 'asc' }, include: { staff: PERSON } },
      resultedBy: PERSON,
      releasedBy: PERSON,
    },
  },
} satisfies Prisma.LabOrderInclude;
export type OrderRow = Prisma.LabOrderGetPayload<{ include: typeof ORDER_INCLUDE }>;
type ItemRow = OrderRow['items'][number];
type ParamRow = ItemRow['test']['parameters'][number];

const toRange = (r: ParamRow['ranges'][number]): RangeLike => ({
  sex: r.sex as Sex | null,
  ageMinYears: r.ageMinYears,
  ageMaxYears: r.ageMaxYears,
  low: num(r.low),
  high: num(r.high),
  criticalLow: num(r.criticalLow),
  criticalHigh: num(r.criticalHigh),
  text: r.text,
});

export function orderStatus(items: Array<{ status: string }>): 'ORDERED' | 'IN_PROGRESS' | 'COMPLETED' | 'CANCELLED' {
  const live = items.filter((i) => i.status !== 'CANCELLED');
  if (live.length === 0) return 'CANCELLED';
  if (live.every((i) => i.status === 'RELEASED')) return 'COMPLETED';
  if (live.every((i) => i.status === 'ORDERED')) return 'ORDERED';
  return 'IN_PROGRESS';
}

/** The version a clinician may see: the verified one (during a correction, the previous version). */
export function visibleVersion(item: { status: string; resultVersion: number }): number | null {
  if (item.status === 'VERIFIED' || item.status === 'RELEASED') return item.resultVersion;
  return item.resultVersion > 1 ? item.resultVersion - 1 : null;
}

const STAGES: Record<LabWorklistQuery['stage'], string[] | null> = {
  collect: ['ORDERED'],
  receive: ['COLLECTED'],
  enter: ['RECEIVED', 'IN_PROCESS'],
  verify: ['RESULTED'],
  release: ['VERIFIED'],
  done: ['RELEASED', 'CANCELLED'],
  all: null,
};

/**
 * Laboratory workflow: order → sample collection → receipt → result entry → verification by a second
 * person → release to the patient portal. Verified results are frozen (database trigger); corrections
 * are new versions that must be verified again.
 */
@Injectable()
export class LabService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly care: CareAccessService,
  ) {}

  isLabStaff(ctx: ClinicalCtx) {
    return has(ctx, 'lab.sample.manage') || has(ctx, 'lab.result.enter') || has(ctx, 'lab.result.verify') || has(ctx, 'lab.report.release');
  }

  /** Lab staff work on any order of their hospital; clinicians need a care relationship (audited). */
  private async assertView(ctx: ClinicalCtx, patientId: string, breakGlassReason?: string) {
    if (this.isLabStaff(ctx)) return 'lab' as const;
    await this.care.assertRead(ctx, patientId, 'lab', breakGlassReason);
    return 'clinician' as const;
  }

  private async loadOrder(db: Tx | PrismaService, ctx: ClinicalCtx, orderId: string): Promise<OrderRow> {
    const o = await db.labOrder.findFirst({ where: { id: orderId, hospitalId: ctx.scope.hospitalId }, include: ORDER_INCLUDE });
    if (!o) throw Errors.notFound('Lab order');
    return o;
  }

  private async loadItem(tx: Tx, ctx: ClinicalCtx, itemId: string) {
    const item = await tx.labOrderItem.findFirst({ where: { id: itemId, order: { hospitalId: ctx.scope.hospitalId } }, include: { order: true, sample: true } });
    if (!item) throw Errors.notFound('Lab test');
    return item;
  }

  // ───────────── Ordering ─────────────

  async createOrder(ctx: ClinicalCtx, visitId: string, input: LabOrderInput) {
    const staffId = requireStaff(ctx);
    return this.prisma.$transaction(async (tx) => {
      const visit = await tx.visit.findFirst({ where: { id: visitId, hospitalId: ctx.scope.hospitalId }, include: { patient: { select: { status: true } } } });
      if (!visit) throw Errors.notFound('Visit');
      if (visit.doctorStaffId !== staffId) throw Errors.forbidden('Only the treating doctor can order investigations for this visit', 'NOT_TREATING_DOCTOR');
      if (visit.status !== 'OPEN') throw Errors.conflict('This visit is closed', 'VISIT_CLOSED');
      if (visit.patient.status === 'MERGED') throw Errors.conflict('This patient record was merged into another', 'PATIENT_MERGED');

      const packages = input.packageIds.length
        ? await tx.labPackage.findMany({
            where: { id: { in: input.packageIds }, hospitalId: ctx.scope.hospitalId, isActive: true },
            include: { items: { include: { test: { include: { parameters: { where: { isActive: true }, select: { id: true } } } } } } },
          })
        : [];
      if (packages.length !== new Set(input.packageIds).size) throw Errors.badRequest('Some packages are not available', 'PACKAGE_NOT_AVAILABLE');
      const tests = input.testIds.length
        ? await tx.labTest.findMany({ where: { id: { in: input.testIds }, hospitalId: ctx.scope.hospitalId, isActive: true }, include: { parameters: { where: { isActive: true }, select: { id: true } } } })
        : [];
      if (tests.length !== new Set(input.testIds).size) throw Errors.badRequest('Some tests are not available', 'TEST_NOT_AVAILABLE');

      const lines: Array<{ testId: string; testName: string; price: number; packageId: string | null }> = [];
      const seen = new Set<string>();
      for (const p of packages) {
        if (p.items.some((i) => !i.test.isActive || i.test.parameters.length === 0)) throw Errors.badRequest(`Package ${p.name} contains a test that is not available`, 'TEST_NOT_AVAILABLE');
        const shares = allocatePackagePrice(Number(p.price), p.items.map((i) => Number(i.test.price)));
        p.items.forEach((i, n) => {
          if (seen.has(i.testId)) return;
          seen.add(i.testId);
          lines.push({ testId: i.testId, testName: i.test.name, price: shares[n]!, packageId: p.id });
        });
      }
      for (const t of tests) {
        if (t.parameters.length === 0) throw Errors.badRequest(`${t.name} has no parameters configured`, 'TEST_NOT_AVAILABLE');
        if (seen.has(t.id)) continue;
        seen.add(t.id);
        lines.push({ testId: t.id, testName: t.name, price: Number(t.price), packageId: null });
      }

      const order = await tx.labOrder.create({
        data: {
          orderNumber: await nextReadableId(tx, 'LAB_ORDER'),
          hospitalId: ctx.scope.hospitalId,
          patientId: visit.patientId,
          visitId: visit.id,
          orderedByStaffId: staffId,
          priority: input.priority,
          clinicalNotes: input.clinicalNotes ?? null,
          items: { create: lines.map((l) => ({ testId: l.testId, testName: l.testName, priceSnapshot: l.price, packageId: l.packageId })) },
        },
      });
      await clinicalEvent(
        this.audit,
        tx,
        ctx,
        'lab.order.created',
        'LabOrder',
        order.id,
        { orderNumber: order.orderNumber, patientId: visit.patientId, visitId: visit.id, tests: lines.length, priority: input.priority },
        { eventType: 'lab.order.created', payload: { orderId: order.id, orderNumber: order.orderNumber, priority: input.priority, patientId: visit.patientId } },
      );
      return this.view(ctx, await this.loadOrder(tx, ctx, order.id), 'lab');
    });
  }

  // ───────────── Worklist and order detail ─────────────

  async worklist(ctx: ClinicalCtx, q: LabWorklistQuery) {
    const statuses = STAGES[q.stage];
    const hospital = await this.prisma.hospital.findUniqueOrThrow({ where: { id: ctx.scope.hospitalId }, select: { timezone: true } });
    const date = q.date ?? (q.stage === 'done' ? localDate(new Date(), hospital.timezone) : undefined);
    const created = date ? { gte: zonedToUtc(date, 0, hospital.timezone), lt: zonedToUtc(date, 1440, hospital.timezone) } : undefined;
    const orders = await this.prisma.labOrder.findMany({
      where: {
        hospitalId: ctx.scope.hospitalId,
        ...(created ? { createdAt: created } : {}),
        ...(statuses ? { items: { some: { status: { in: statuses as never } } } } : {}),
        ...(q.q
          ? { OR: [{ orderNumber: { contains: q.q, mode: 'insensitive' } }, { patient: { fullName: { contains: q.q, mode: 'insensitive' } } }, { patient: { globalPatientId: { contains: q.q, mode: 'insensitive' } } }, { samples: { some: { sampleNumber: { contains: q.q, mode: 'insensitive' } } } }] }
          : {}),
      },
      include: {
        patient: { select: { id: true, globalPatientId: true, fullName: true, dateOfBirth: true, gender: true } },
        orderedBy: PERSON,
        items: { orderBy: { createdAt: 'asc' }, select: { id: true, testName: true, status: true, sampleId: true, test: { select: { specimenType: true } } } },
        samples: { where: { status: { not: 'REJECTED' } }, select: { id: true, sampleNumber: true, specimenType: true, status: true } },
        _count: { select: { items: { where: { alerts: { some: { acknowledgedAt: null } } } } } },
      },
      take: 300,
    });
    orders.sort(byPriorityThenAge);
    return orders.map((o) => ({
      id: o.id,
      orderNumber: o.orderNumber,
      priority: o.priority,
      createdAt: o.createdAt.toISOString(),
      status: orderStatus(o.items),
      patient: { ...o.patient, dateOfBirth: o.patient.dateOfBirth.toISOString().slice(0, 10) },
      orderedBy: o.orderedBy.user.fullName,
      openCriticalAlerts: o._count.items,
      samples: o.samples,
      items: o.items.map((i) => ({ id: i.id, testName: i.testName, status: i.status, specimenType: i.test.specimenType, sampleId: i.sampleId, inStage: !statuses || statuses.includes(i.status) })),
    }));
  }

  async getOrder(ctx: ClinicalCtx, orderId: string, breakGlassReason?: string) {
    const o = await this.loadOrder(this.prisma, ctx, orderId);
    const mode = await this.assertView(ctx, o.patientId, breakGlassReason);
    return this.view(ctx, o, mode);
  }

  /** Staff view shows the working version and entry form; clinicians see verified versions only. */
  view(ctx: ClinicalCtx, o: OrderRow, mode: 'lab' | 'clinician') {
    const sex = (o.patient.gender ?? null) as Sex | null;
    return {
      id: o.id,
      orderNumber: o.orderNumber,
      reportNumber: o.report?.reportNumber ?? null,
      priority: o.priority,
      clinicalNotes: o.clinicalNotes,
      status: orderStatus(o.items),
      createdAt: o.createdAt.toISOString(),
      orderedBy: { staffId: o.orderedBy.id, fullName: o.orderedBy.user.fullName },
      reviewed: o.reviewedAt ? { at: o.reviewedAt.toISOString(), by: o.reviewedBy?.user.fullName ?? null } : null,
      visit: o.visit,
      patient: { id: o.patient.id, globalPatientId: o.patient.globalPatientId, fullName: o.patient.fullName, dateOfBirth: o.patient.dateOfBirth.toISOString().slice(0, 10), gender: o.patient.gender },
      samples: o.samples.map((s) => ({
        id: s.id,
        sampleNumber: s.sampleNumber,
        specimenType: s.specimenType,
        status: s.status,
        collectedAt: s.collectedAt.toISOString(),
        collectedBy: s.collectedBy.user.fullName,
        receivedAt: s.receivedAt?.toISOString() ?? null,
        rejectedAt: s.rejectedAt?.toISOString() ?? null,
        rejectionReason: s.rejectionReason,
      })),
      items: o.items.map((i) => {
        const sample = o.samples.find((s) => s.id === i.sampleId);
        const age = ageInYears(o.patient.dateOfBirth, sample?.collectedAt ?? new Date());
        const version = mode === 'lab' ? i.resultVersion : visibleVersion(i);
        const results = version === null ? [] : i.results.filter((r) => r.version === version);
        const paramOrder = new Map(i.test.parameters.map((p) => [p.id, p.sortOrder]));
        return {
          id: i.id,
          testId: i.testId,
          testName: i.testName,
          specimenType: i.test.specimenType,
          package: i.package,
          status: i.status,
          sampleId: i.sampleId,
          price: Number(i.priceSnapshot),
          resultVersion: i.resultVersion,
          shownVersion: version,
          releasedVersion: i.releasedVersion,
          correctionInProgress: i.resultVersion > 1 && !['VERIFIED', 'RELEASED'].includes(i.status),
          correctionReason: i.correctionReason,
          resultedAt: i.resultedAt?.toISOString() ?? null,
          resultedBy: i.resultedBy?.user.fullName ?? null,
          verifiedAt: i.verifiedAt?.toISOString() ?? null,
          releasedAt: i.releasedAt?.toISOString() ?? null,
          cancelReason: i.cancelReason,
          results: results
            .sort((a, b) => (paramOrder.get(a.parameterId) ?? 0) - (paramOrder.get(b.parameterId) ?? 0))
            .map((r) => ({
              id: r.id,
              parameterId: r.parameterId,
              name: i.test.parameters.find((p) => p.id === r.parameterId)?.name ?? 'Parameter',
              value: r.value,
              unit: r.unit,
              referenceText: r.referenceText,
              flag: r.flag,
              comment: r.comment,
              enteredBy: r.enteredBy.user.fullName,
              enteredAt: r.enteredAt.toISOString(),
              locked: r.locked,
            })),
          verifications: i.verifications.map((v) => ({ version: v.version, approved: v.approved, comment: v.comment, by: v.staff.user.fullName, at: v.createdAt.toISOString() })),
          // The entry form: active parameters with the range that applies to this patient.
          parameters:
            mode === 'lab'
              ? i.test.parameters
                  .filter((p) => p.isActive)
                  .map((p) => {
                    const range = pickRange(p.ranges.map(toRange), sex, age);
                    return { id: p.id, code: p.code, name: p.name, unit: p.unit, valueType: p.valueType, options: p.options, decimals: p.decimals, referenceText: rangeText(range, p.decimals) };
                  })
              : undefined,
        };
      }),
    };
  }

  // ───────────── Samples ─────────────

  async collect(ctx: ClinicalCtx, orderId: string, input: CollectSampleInput) {
    const staffId = requireStaff(ctx);
    return this.prisma.$transaction(async (tx) => {
      const order = await tx.labOrder.findFirst({ where: { id: orderId, hospitalId: ctx.scope.hospitalId }, include: { patient: { select: { status: true } } } });
      if (!order) throw Errors.notFound('Lab order');
      const items = await tx.labOrderItem.findMany({ where: { id: { in: input.itemIds }, orderId } });
      if (items.length !== new Set(input.itemIds).size) throw Errors.badRequest('Some tests are not part of this order', 'ITEM_NOT_IN_ORDER');
      if (items.some((i) => i.status !== 'ORDERED')) throw Errors.conflict('Some tests already have a sample or were cancelled', 'INVALID_STATUS_TRANSITION');
      // Join an open sample of the same specimen type if there is one (one tube, many tests).
      let sample = await tx.labSample.findFirst({ where: { orderId, status: { not: 'REJECTED' }, specimenType: { equals: input.specimenType, mode: 'insensitive' } } });
      if (!sample) {
        sample = await tx.labSample.create({
          data: { sampleNumber: await nextReadableId(tx, 'LAB_SAMPLE'), hospitalId: ctx.scope.hospitalId, orderId, specimenType: input.specimenType, collectedById: staffId },
        });
      }
      const next = sample.status === 'RECEIVED' ? 'RECEIVED' : 'COLLECTED';
      const moved = await tx.labOrderItem.updateMany({ where: { id: { in: input.itemIds }, orderId, status: 'ORDERED' }, data: { status: next, sampleId: sample.id } });
      if (moved.count !== items.length) throw Errors.conflict('The tests changed while you were working; reload and try again', 'STATUS_CHANGED');
      await clinicalEvent(
        this.audit,
        tx,
        ctx,
        'lab.sample.collected',
        'LabSample',
        sample.id,
        { sampleNumber: sample.sampleNumber, orderId, tests: items.length },
        { eventType: 'lab.sample.collected', payload: { orderId, sampleId: sample.id, sampleNumber: sample.sampleNumber } },
      );
      return { sampleId: sample.id, sampleNumber: sample.sampleNumber, status: sample.status, order: this.view(ctx, await this.loadOrder(tx, ctx, orderId), 'lab') };
    });
  }

  async receive(ctx: ClinicalCtx, sampleId: string) {
    const staffId = requireStaff(ctx);
    return this.prisma.$transaction(async (tx) => {
      const s = await tx.labSample.findFirst({ where: { id: sampleId, hospitalId: ctx.scope.hospitalId } });
      if (!s) throw Errors.notFound('Sample');
      const done = await tx.labSample.updateMany({ where: { id: sampleId, status: 'COLLECTED' }, data: { status: 'RECEIVED', receivedAt: new Date(), receivedById: staffId } });
      if (done.count === 0) throw Errors.conflict('Only a collected sample can be received', 'INVALID_STATUS_TRANSITION');
      await tx.labOrderItem.updateMany({ where: { sampleId, status: 'COLLECTED' }, data: { status: 'RECEIVED' } });
      await clinicalEvent(this.audit, tx, ctx, 'lab.sample.received', 'LabSample', sampleId, { sampleNumber: s.sampleNumber, orderId: s.orderId });
      return this.view(ctx, await this.loadOrder(tx, ctx, s.orderId), 'lab');
    });
  }

  /** A rejected sample sends its tests back to "ordered" for recollection; draft results are discarded. */
  async rejectSample(ctx: ClinicalCtx, sampleId: string, input: RejectSampleInput) {
    const staffId = requireStaff(ctx);
    return this.prisma.$transaction(async (tx) => {
      const s = await tx.labSample.findFirst({ where: { id: sampleId, hospitalId: ctx.scope.hospitalId }, include: { items: true } });
      if (!s) throw Errors.notFound('Sample');
      if (s.status === 'REJECTED') throw Errors.conflict('This sample was already rejected', 'INVALID_STATUS_TRANSITION');
      if (s.items.some((i) => !['COLLECTED', 'RECEIVED', 'IN_PROCESS', 'CANCELLED'].includes(i.status) || i.resultVersion > 1)) {
        throw Errors.conflict('Results from this sample were already submitted or verified; it can no longer be rejected', 'SAMPLE_IN_USE');
      }
      await tx.labSample.update({ where: { id: sampleId }, data: { status: 'REJECTED', rejectedAt: new Date(), rejectedById: staffId, rejectionReason: input.reason } });
      const live = s.items.filter((i) => i.status !== 'CANCELLED').map((i) => i.id);
      await tx.labResult.deleteMany({ where: { orderItemId: { in: live }, locked: false } });
      await tx.labOrderItem.updateMany({ where: { id: { in: live } }, data: { status: 'ORDERED', sampleId: null } });
      await tx.labOrderItem.updateMany({ where: { sampleId, status: 'CANCELLED' }, data: { sampleId: null } });
      await clinicalEvent(
        this.audit,
        tx,
        ctx,
        'lab.sample.rejected',
        'LabSample',
        sampleId,
        { sampleNumber: s.sampleNumber, orderId: s.orderId, tests: live.length },
        { eventType: 'lab.sample.rejected', payload: { orderId: s.orderId, sampleId } },
      );
      return this.view(ctx, await this.loadOrder(tx, ctx, s.orderId), 'lab');
    });
  }

  // ───────────── Results ─────────────

  async enterResults(ctx: ClinicalCtx, itemId: string, input: LabResultEntryInput) {
    const staffId = requireStaff(ctx);
    return this.prisma.$transaction(async (tx) => {
      const item = await this.loadItem(tx, ctx, itemId);
      if (!['RECEIVED', 'IN_PROCESS'].includes(item.status)) {
        throw Errors.conflict(item.status === 'RESULTED' ? 'These results are waiting for verification; ask the verifier to send them back to change them' : 'Results can be entered only after the sample is received', 'INVALID_STATUS_TRANSITION');
      }
      const patient = await tx.patient.findUniqueOrThrow({ where: { id: item.order.patientId }, select: { dateOfBirth: true, gender: true } });
      const params = await tx.labParameter.findMany({ where: { testId: item.testId, isActive: true }, include: { ranges: true } });
      const byId = new Map(params.map((p) => [p.id, p]));
      const ids = input.results.map((r) => r.parameterId);
      if (new Set(ids).size !== ids.length) throw Errors.badRequest('A parameter appears twice', 'DUPLICATE_PARAMETER');
      const age = ageInYears(patient.dateOfBirth, item.sample?.collectedAt ?? new Date());
      for (const r of input.results) {
        const p = byId.get(r.parameterId);
        if (!p) throw Errors.badRequest('A value was given for a parameter this test does not have', 'UNKNOWN_PARAMETER');
        const range = pickRange(p.ranges.map(toRange), (patient.gender ?? null) as Sex | null, age);
        const ev = evaluate(p, r.value, range, r.abnormal ?? false);
        const data = {
          value: ev.value,
          numericValue: ev.numericValue,
          unit: p.unit,
          referenceText: rangeText(range, p.decimals),
          referenceLow: range?.low ?? null,
          referenceHigh: range?.high ?? null,
          flag: ev.flag,
          comment: r.comment ?? null,
          enteredById: staffId,
          enteredAt: new Date(),
        };
        await tx.labResult.upsert({
          where: { orderItemId_parameterId_version: { orderItemId: itemId, parameterId: p.id, version: item.resultVersion } },
          create: { ...data, orderItemId: itemId, parameterId: p.id, version: item.resultVersion },
          update: data,
        });
      }
      if (input.submit) {
        const entered = await tx.labResult.count({ where: { orderItemId: itemId, version: item.resultVersion, parameterId: { in: params.map((p) => p.id) } } });
        if (entered < params.length) throw Errors.badRequest(`Enter all ${params.length} values before submitting (${entered} entered)`, 'RESULTS_INCOMPLETE');
      }
      const next = input.submit ? 'RESULTED' : 'IN_PROCESS';
      const moved = await tx.labOrderItem.updateMany({
        where: { id: itemId, status: { in: ['RECEIVED', 'IN_PROCESS'] }, resultVersion: item.resultVersion },
        data: { status: next, ...(input.submit ? { resultedAt: new Date(), resultedById: staffId } : {}) },
      });
      if (moved.count === 0) throw Errors.conflict('The test changed while you were working; reload and try again', 'STATUS_CHANGED');
      await clinicalEvent(
        this.audit,
        tx,
        ctx,
        input.submit ? 'lab.result.submitted' : 'lab.result.saved',
        'LabOrderItem',
        itemId,
        { orderId: item.orderId, version: item.resultVersion, values: input.results.length },
        input.submit ? { eventType: 'lab.result.entered', payload: { orderId: item.orderId, itemId } } : undefined,
      );
      return this.view(ctx, await this.loadOrder(tx, ctx, item.orderId), 'lab');
    });
  }

  /** Verification by someone other than whoever entered the values. Locks them; raises critical alerts. */
  async verify(ctx: ClinicalCtx, itemId: string, input: LabVerifyInput) {
    const staffId = requireStaff(ctx);
    if (input.release && !has(ctx, 'lab.report.release')) throw Errors.forbidden('You cannot release reports', 'FORBIDDEN');
    return this.prisma.$transaction(async (tx) => {
      const item = await this.loadItem(tx, ctx, itemId);
      if (item.status !== 'RESULTED') throw Errors.conflict('Only submitted results can be verified', 'INVALID_STATUS_TRANSITION');
      const results = await tx.labResult.findMany({ where: { orderItemId: itemId, version: item.resultVersion }, include: { parameter: { select: { name: true } } } });
      if (results.some((r) => r.enteredById === staffId) || item.resultedById === staffId) {
        throw Errors.forbidden('Results must be verified by someone other than the person who entered them', 'SELF_VERIFICATION');
      }
      const moved = await tx.labOrderItem.updateMany({ where: { id: itemId, status: 'RESULTED', resultVersion: item.resultVersion }, data: { status: 'VERIFIED', verifiedAt: new Date() } });
      if (moved.count === 0) throw Errors.conflict('The test changed while you were working; reload and try again', 'STATUS_CHANGED');
      await tx.labResult.updateMany({ where: { orderItemId: itemId, version: item.resultVersion }, data: { locked: true } });
      await tx.labVerification.create({ data: { orderItemId: itemId, version: item.resultVersion, approved: true, comment: input.comment ?? null, staffId } });

      const critical = results.filter((r) => isCritical(r.flag));
      for (const r of critical) {
        await tx.labCriticalAlert.create({
          data: { hospitalId: ctx.scope.hospitalId, orderItemId: itemId, patientId: item.order.patientId, doctorStaffId: item.order.orderedByStaffId, parameterName: r.parameter.name, value: `${r.value}${r.unit ? ` ${r.unit}` : ''}`, flag: r.flag },
        });
      }
      await clinicalEvent(
        this.audit,
        tx,
        ctx,
        'lab.result.verified',
        'LabOrderItem',
        itemId,
        { orderId: item.orderId, version: item.resultVersion, abnormal: results.filter((r) => isAbnormal(r.flag)).length, critical: critical.length },
        { eventType: 'lab.report.verified', payload: { orderId: item.orderId, itemId, critical: critical.length, doctorStaffId: item.order.orderedByStaffId } },
      );
      if (critical.length) {
        await tx.transactionalOutbox.create({
          data: { eventType: 'lab.critical_value', aggregateType: 'LabOrderItem', aggregateId: itemId, hospitalId: ctx.scope.hospitalId, payload: { orderId: item.orderId, doctorStaffId: item.order.orderedByStaffId, count: critical.length } },
        });
      }
      if (input.release) await this.releaseItems(tx, ctx, staffId, item.orderId, [itemId]);
      return this.view(ctx, await this.loadOrder(tx, ctx, item.orderId), 'lab');
    });
  }

  async sendBack(ctx: ClinicalCtx, itemId: string, input: LabSendBackInput) {
    const staffId = requireStaff(ctx);
    return this.prisma.$transaction(async (tx) => {
      const item = await this.loadItem(tx, ctx, itemId);
      const moved = await tx.labOrderItem.updateMany({ where: { id: itemId, status: 'RESULTED' }, data: { status: 'IN_PROCESS', resultedAt: null, resultedById: null } });
      if (moved.count === 0) throw Errors.conflict('Only submitted results can be sent back', 'INVALID_STATUS_TRANSITION');
      await tx.labVerification.create({ data: { orderItemId: itemId, version: item.resultVersion, approved: false, comment: input.reason, staffId } });
      await clinicalEvent(this.audit, tx, ctx, 'lab.result.sent_back', 'LabOrderItem', itemId, { orderId: item.orderId, version: item.resultVersion });
      return this.view(ctx, await this.loadOrder(tx, ctx, item.orderId), 'lab');
    });
  }

  private async releaseItems(tx: Tx, ctx: ClinicalCtx, staffId: string, orderId: string, itemIds?: string[]) {
    const items = await tx.labOrderItem.findMany({ where: { orderId, status: 'VERIFIED', ...(itemIds ? { id: { in: itemIds } } : {}) } });
    if (items.length === 0) throw Errors.conflict('There are no verified results to release', 'NOTHING_TO_RELEASE');
    const now = new Date();
    for (const i of items) {
      await tx.labOrderItem.update({ where: { id: i.id }, data: { status: 'RELEASED', releasedVersion: i.resultVersion, releasedAt: now, releasedById: staffId } });
    }
    const order = await tx.labOrder.findUniqueOrThrow({ where: { id: orderId }, include: { report: true } });
    const report = order.report ?? (await tx.labReport.create({ data: { reportNumber: await nextReadableId(tx, 'LAB_REPORT'), orderId, hospitalId: order.hospitalId, patientId: order.patientId } }));
    await clinicalEvent(
      this.audit,
      tx,
      ctx,
      'lab.report.released',
      'LabOrder',
      orderId,
      { reportNumber: report.reportNumber, tests: items.length, patientId: order.patientId },
      { eventType: 'lab.report.released', payload: { orderId, reportNumber: report.reportNumber, patientId: order.patientId } },
    );
  }

  async release(ctx: ClinicalCtx, orderId: string) {
    const staffId = requireStaff(ctx);
    return this.prisma.$transaction(async (tx) => {
      await this.loadOrder(tx, ctx, orderId);
      await this.releaseItems(tx, ctx, staffId, orderId);
      return this.view(ctx, await this.loadOrder(tx, ctx, orderId), 'lab');
    });
  }

  /** A new result version after verification. The released version stays visible until the new one is released. */
  async correct(ctx: ClinicalCtx, itemId: string, input: CorrectionInput) {
    const staffId = requireStaff(ctx);
    return this.prisma.$transaction(async (tx) => {
      const item = await this.loadItem(tx, ctx, itemId);
      if (!['VERIFIED', 'RELEASED'].includes(item.status)) throw Errors.conflict('Only verified results can be corrected; edit unverified results directly', 'INVALID_STATUS_TRANSITION');
      const next = item.resultVersion + 1;
      const moved = await tx.labOrderItem.updateMany({
        where: { id: itemId, resultVersion: item.resultVersion, status: { in: ['VERIFIED', 'RELEASED'] } },
        data: { resultVersion: next, status: 'IN_PROCESS', correctionReason: input.reason, verifiedAt: null, resultedAt: null, resultedById: null },
      });
      if (moved.count === 0) throw Errors.conflict('The test changed while you were working; reload and try again', 'STATUS_CHANGED');
      const prev = await tx.labResult.findMany({ where: { orderItemId: itemId, version: item.resultVersion } });
      await tx.labResult.createMany({
        data: prev.map((r) => ({
          orderItemId: itemId,
          parameterId: r.parameterId,
          version: next,
          value: r.value,
          numericValue: r.numericValue,
          unit: r.unit,
          referenceText: r.referenceText,
          referenceLow: r.referenceLow,
          referenceHigh: r.referenceHigh,
          flag: r.flag,
          comment: r.comment,
          enteredById: staffId,
        })),
      });
      await clinicalEvent(
        this.audit,
        tx,
        ctx,
        'lab.result.correction_started',
        'LabOrderItem',
        itemId,
        { orderId: item.orderId, fromVersion: item.resultVersion, toVersion: next },
        { eventType: 'lab.result.corrected', payload: { orderId: item.orderId, itemId, version: next } },
      );
      return this.view(ctx, await this.loadOrder(tx, ctx, item.orderId), 'lab');
    });
  }

  async cancelItem(ctx: ClinicalCtx, itemId: string, input: InvestigationCancelInput) {
    requireAny(ctx, 'investigation.order', 'lab.sample.manage');
    const staffId = requireStaff(ctx);
    return this.prisma.$transaction(async (tx) => {
      const item = await this.loadItem(tx, ctx, itemId);
      if (!has(ctx, 'lab.sample.manage') && item.order.orderedByStaffId !== staffId) throw Errors.forbidden('Only the ordering doctor or the laboratory can cancel this test', 'NOT_ORDERING_DOCTOR');
      if (item.resultVersion > 1) throw Errors.conflict('This test has verified results; correct them instead of cancelling', 'INVALID_STATUS_TRANSITION');
      const moved = await tx.labOrderItem.updateMany({
        where: { id: itemId, status: { in: ['ORDERED', 'COLLECTED', 'RECEIVED', 'IN_PROCESS'] } },
        data: { status: 'CANCELLED', cancelledAt: new Date(), cancelReason: input.reason },
      });
      if (moved.count === 0) throw Errors.conflict('Tests with submitted or verified results cannot be cancelled', 'INVALID_STATUS_TRANSITION');
      await clinicalEvent(this.audit, tx, ctx, 'lab.item.cancelled', 'LabOrderItem', itemId, { orderId: item.orderId });
      return this.view(ctx, await this.loadOrder(tx, ctx, item.orderId), this.isLabStaff(ctx) ? 'lab' : 'clinician');
    });
  }

  // ───────────── Clinician side ─────────────

  async review(ctx: ClinicalCtx, orderId: string) {
    const staffId = requireStaff(ctx);
    return this.prisma.$transaction(async (tx) => {
      const o = await this.loadOrder(tx, ctx, orderId);
      if (o.orderedByStaffId !== staffId && !(await this.care.hasCareRelationship(staffId, ctx.scope.hospitalId, o.patientId, tx))) {
        throw Errors.forbidden('You have no care relationship with this patient here', 'CARE_RELATIONSHIP_REQUIRED');
      }
      if (!o.items.some((i) => visibleVersion(i) !== null)) throw Errors.conflict('There are no verified results to review yet', 'NOTHING_TO_REVIEW');
      await tx.labOrder.update({ where: { id: orderId }, data: { reviewedAt: new Date(), reviewedById: staffId } });
      await clinicalEvent(this.audit, tx, ctx, 'lab.report.reviewed', 'LabOrder', orderId, { orderNumber: o.orderNumber, patientId: o.patientId });
      return this.view(ctx, await this.loadOrder(tx, ctx, orderId), 'clinician');
    });
  }

  async acknowledge(ctx: ClinicalCtx, alertId: string, input: AcknowledgeInput) {
    const staffId = requireStaff(ctx);
    return this.prisma.$transaction(async (tx) => {
      const a = await tx.labCriticalAlert.findFirst({ where: { id: alertId, hospitalId: ctx.scope.hospitalId } });
      if (!a) throw Errors.notFound('Critical result alert');
      if (a.doctorStaffId !== staffId && !(await this.care.hasCareRelationship(staffId, ctx.scope.hospitalId, a.patientId, tx))) {
        throw Errors.forbidden('You have no care relationship with this patient here', 'CARE_RELATIONSHIP_REQUIRED');
      }
      const done = await tx.labCriticalAlert.updateMany({ where: { id: alertId, acknowledgedAt: null }, data: { acknowledgedAt: new Date(), acknowledgedById: staffId, acknowledgeNote: input.note ?? null } });
      if (done.count === 0) throw Errors.conflict('This alert was already acknowledged', 'ALREADY_ACKNOWLEDGED');
      await clinicalEvent(this.audit, tx, ctx, 'lab.critical.acknowledged', 'LabCriticalAlert', alertId, { patientId: a.patientId, orderItemId: a.orderItemId });
      return { id: alertId, acknowledgedAt: new Date().toISOString() };
    });
  }

  /** Open critical alerts in this hospital, for the lab to phone the doctor. */
  async openAlerts(ctx: ClinicalCtx) {
    const rows = await this.prisma.labCriticalAlert.findMany({
      where: { hospitalId: ctx.scope.hospitalId, acknowledgedAt: null },
      orderBy: { raisedAt: 'asc' },
      include: { patient: { select: { id: true, globalPatientId: true, fullName: true } }, doctor: PERSON, orderItem: { select: { testName: true, order: { select: { id: true, orderNumber: true } } } } },
    });
    return rows.map((a) => ({
      id: a.id,
      raisedAt: a.raisedAt.toISOString(),
      parameterName: a.parameterName,
      value: a.value,
      flag: a.flag,
      testName: a.orderItem.testName,
      order: a.orderItem.order,
      patient: a.patient,
      doctor: { staffId: a.doctor.id, fullName: a.doctor.user.fullName },
    }));
  }
}
