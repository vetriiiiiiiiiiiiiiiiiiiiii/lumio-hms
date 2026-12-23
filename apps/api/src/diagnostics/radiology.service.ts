import { Inject, Injectable } from '@nestjs/common';
import { nextReadableId, Prisma } from '@lumio/db';
import type {
  CorrectionInput,
  InvestigationCancelInput,
  RadiologyOrderInput,
  RadiologyPriorityInput,
  RadiologyReportInput,
  RadiologyScheduleInput,
  RadiologyStartInput,
  RadiologyWorklistQuery,
} from '@lumio/validation';
import { AuditService } from '../audit/audit.service';
import { APP_CONFIG, type AppConfig } from '../common/config/env';
import { Errors } from '../common/http/app-exception';
import { PrismaService } from '../common/prisma/prisma.service';
import { CareAccessService } from '../clinical/care-access.service';
import { has, requireAny, requireStaff, type ClinicalCtx, type Tx } from '../clinical/context';
import { clinicalEvent } from '../clinical/events';
import { zonedToUtc } from '../scheduling/time';
import { byPriorityThenAge } from './lab-logic';
import { StorageService } from './storage.service';

const PERSON = { select: { id: true, user: { select: { fullName: true } } } } as const;

export const RAD_INCLUDE = {
  patient: { select: { id: true, globalPatientId: true, fullName: true, dateOfBirth: true, gender: true, status: true } },
  visit: { select: { id: true, visitNumber: true } },
  service: { select: { id: true, code: true, bodyPart: true, preparationInstructions: true } },
  orderedBy: PERSON,
  technician: PERSON,
  radiologist: PERSON,
  reviewedBy: PERSON,
  reports: { orderBy: { version: 'asc' }, include: { author: PERSON, verifiedBy: PERSON } },
  attachments: { orderBy: { createdAt: 'asc' }, include: { uploadedBy: PERSON } },
} satisfies Prisma.RadiologyOrderInclude;
export type RadRow = Prisma.RadiologyOrderGetPayload<{ include: typeof RAD_INCLUDE }>;

export const ATTACHMENT_TYPES: Record<string, string> = {
  'application/pdf': 'pdf',
  'image/jpeg': 'jpg',
  'image/png': 'png',
  'application/dicom': 'dcm',
};

/** Byte signatures, so a file's declared type matches its contents. */
export function sniffType(data: Buffer, declared: string): boolean {
  if (declared === 'application/pdf') return data.subarray(0, 5).toString('latin1') === '%PDF-';
  if (declared === 'image/jpeg') return data[0] === 0xff && data[1] === 0xd8 && data[2] === 0xff;
  if (declared === 'image/png') return data.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
  if (declared === 'application/dicom') return data.length > 132 && data.subarray(128, 132).toString('latin1') === 'DICM';
  return false;
}

export interface UploadedFile {
  originalname: string;
  mimetype: string;
  size: number;
  buffer: Buffer;
}

const OPEN: Prisma.EnumRadiologyOrderStatusFilter = { notIn: ['VERIFIED', 'CANCELLED'] };

/**
 * Radiology: order → schedule (urgent first) → perform → report → verify and release → corrections as
 * new versions. Images and documents are stored privately and streamed only after an access check.
 * There is no PACS/DICOM integration yet; DICOM files can be attached but are not viewed in the app.
 */
@Injectable()
export class RadiologyService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly care: CareAccessService,
    private readonly storage: StorageService,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
  ) {}

  isRadiologyStaff(ctx: ClinicalCtx) {
    return has(ctx, 'radiology.schedule.manage') || has(ctx, 'radiology.report.write') || has(ctx, 'radiology.report.verify');
  }

  private async assertView(ctx: ClinicalCtx, patientId: string, breakGlassReason?: string) {
    if (this.isRadiologyStaff(ctx)) return 'staff' as const;
    await this.care.assertRead(ctx, patientId, 'radiology', breakGlassReason);
    return 'clinician' as const;
  }

  private async load(db: Tx | PrismaService, ctx: ClinicalCtx, id: string): Promise<RadRow> {
    const o = await db.radiologyOrder.findFirst({ where: { id, hospitalId: ctx.scope.hospitalId }, include: RAD_INCLUDE });
    if (!o) throw Errors.notFound('Radiology order');
    return o;
  }

  view(o: RadRow, mode: 'staff' | 'clinician') {
    const shown = mode === 'staff' ? o.reports : o.reports.filter((r) => r.status === 'FINAL');
    return {
      id: o.id,
      orderNumber: o.orderNumber,
      reportNumber: o.reportNumber,
      status: o.status,
      priority: o.priority,
      priorityReason: o.priorityReason,
      clinicalIndication: o.clinicalIndication,
      service: { id: o.serviceId, code: o.service.code, name: o.serviceName, modality: o.modality, bodyPart: o.service.bodyPart, preparationInstructions: o.service.preparationInstructions },
      durationMinutes: o.durationMinutes,
      price: Number(o.priceSnapshot),
      patient: { id: o.patient.id, globalPatientId: o.patient.globalPatientId, fullName: o.patient.fullName, dateOfBirth: o.patient.dateOfBirth.toISOString().slice(0, 10), gender: o.patient.gender },
      visit: o.visit,
      orderedBy: { staffId: o.orderedBy.id, fullName: o.orderedBy.user.fullName },
      technician: o.technician ? { staffId: o.technician.id, fullName: o.technician.user.fullName } : null,
      radiologist: o.radiologist ? { staffId: o.radiologist.id, fullName: o.radiologist.user.fullName } : null,
      scheduledAt: o.scheduledAt?.toISOString() ?? null,
      scheduleOverrideReason: o.scheduleOverrideReason,
      startedAt: o.startedAt?.toISOString() ?? null,
      completedAt: o.completedAt?.toISOString() ?? null,
      verifiedAt: o.verifiedAt?.toISOString() ?? null,
      reportVersion: o.reportVersion,
      releasedVersion: o.releasedVersion,
      correctionInProgress: o.reportVersion > 1 && o.status !== 'VERIFIED' && o.status !== 'CANCELLED',
      reviewed: o.reviewedAt ? { at: o.reviewedAt.toISOString(), by: o.reviewedBy?.user.fullName ?? null } : null,
      cancelReason: o.cancelReason,
      createdAt: o.createdAt.toISOString(),
      reports: shown.map((r) => ({
        id: r.id,
        version: r.version,
        status: r.status,
        findings: r.findings,
        impression: r.impression,
        correctionReason: r.correctionReason,
        author: r.author.user.fullName,
        submittedAt: r.submittedAt?.toISOString() ?? null,
        verifiedBy: r.verifiedBy?.user.fullName ?? null,
        verifiedAt: r.verifiedAt?.toISOString() ?? null,
      })),
      attachments: o.attachments.map((a) => ({ id: a.id, fileName: a.fileName, contentType: a.contentType, sizeBytes: a.sizeBytes, uploadedBy: a.uploadedBy.user.fullName, createdAt: a.createdAt.toISOString() })),
    };
  }

  // ───────────── Ordering ─────────────

  async createOrders(ctx: ClinicalCtx, visitId: string, input: RadiologyOrderInput) {
    const staffId = requireStaff(ctx);
    return this.prisma.$transaction(async (tx) => {
      const visit = await tx.visit.findFirst({ where: { id: visitId, hospitalId: ctx.scope.hospitalId }, include: { patient: { select: { status: true } } } });
      if (!visit) throw Errors.notFound('Visit');
      if (visit.doctorStaffId !== staffId) throw Errors.forbidden('Only the treating doctor can order investigations for this visit', 'NOT_TREATING_DOCTOR');
      if (visit.status !== 'OPEN') throw Errors.conflict('This visit is closed', 'VISIT_CLOSED');
      if (visit.patient.status === 'MERGED') throw Errors.conflict('This patient record was merged into another', 'PATIENT_MERGED');
      const ids = [...new Set(input.serviceIds)];
      if (ids.length !== input.serviceIds.length) throw Errors.badRequest('An examination appears twice', 'DUPLICATE_SERVICE');
      const services = await tx.radiologyService.findMany({ where: { id: { in: ids }, hospitalId: ctx.scope.hospitalId, isActive: true } });
      if (services.length !== ids.length) throw Errors.badRequest('Some examinations are not available', 'SERVICE_NOT_AVAILABLE');
      const created: string[] = [];
      for (const s of services) {
        const o = await tx.radiologyOrder.create({
          data: {
            orderNumber: await nextReadableId(tx, 'RADIOLOGY_ORDER'),
            hospitalId: ctx.scope.hospitalId,
            patientId: visit.patientId,
            visitId,
            serviceId: s.id,
            orderedByStaffId: staffId,
            serviceName: s.name,
            modality: s.modality,
            priceSnapshot: s.price,
            durationMinutes: s.durationMinutes,
            priority: input.priority,
            clinicalIndication: input.clinicalIndication,
          },
        });
        created.push(o.id);
        await clinicalEvent(
          this.audit,
          tx,
          ctx,
          'radiology.order.created',
          'RadiologyOrder',
          o.id,
          { orderNumber: o.orderNumber, patientId: visit.patientId, visitId, modality: s.modality, priority: input.priority },
          { eventType: 'radiology.order.created', payload: { orderId: o.id, orderNumber: o.orderNumber, priority: input.priority, modality: s.modality, patientId: visit.patientId } },
        );
      }
      const rows = await tx.radiologyOrder.findMany({ where: { id: { in: created } }, include: RAD_INCLUDE, orderBy: { createdAt: 'asc' } });
      return rows.map((r) => this.view(r, 'staff'));
    });
  }

  // ───────────── Worklist ─────────────

  async worklist(ctx: ClinicalCtx, q: RadiologyWorklistQuery) {
    const hospital = await this.prisma.hospital.findUniqueOrThrow({ where: { id: ctx.scope.hospitalId }, select: { timezone: true } });
    const day = q.date ? { gte: zonedToUtc(q.date, 0, hospital.timezone), lt: zonedToUtc(q.date, 1440, hospital.timezone) } : undefined;
    const rows = await this.prisma.radiologyOrder.findMany({
      where: {
        hospitalId: ctx.scope.hospitalId,
        status: q.status === 'open' ? OPEN : q.status,
        ...(q.modality ? { modality: q.modality } : {}),
        ...(day ? { OR: [{ scheduledAt: day }, { scheduledAt: null, createdAt: day }] } : {}),
      },
      include: { patient: { select: { id: true, globalPatientId: true, fullName: true, dateOfBirth: true, gender: true } }, orderedBy: PERSON, technician: PERSON, radiologist: PERSON },
      take: 300,
    });
    rows.sort(byPriorityThenAge);
    return rows.map((o) => ({
      id: o.id,
      orderNumber: o.orderNumber,
      status: o.status,
      priority: o.priority,
      serviceName: o.serviceName,
      modality: o.modality,
      durationMinutes: o.durationMinutes,
      scheduledAt: o.scheduledAt?.toISOString() ?? null,
      createdAt: o.createdAt.toISOString(),
      clinicalIndication: o.clinicalIndication,
      patient: { ...o.patient, dateOfBirth: o.patient.dateOfBirth.toISOString().slice(0, 10) },
      orderedBy: o.orderedBy.user.fullName,
      technician: o.technician?.user.fullName ?? null,
      radiologist: o.radiologist?.user.fullName ?? null,
      reportVersion: o.reportVersion,
    }));
  }

  async get(ctx: ClinicalCtx, id: string, breakGlassReason?: string) {
    const o = await this.load(this.prisma, ctx, id);
    return this.view(o, await this.assertView(ctx, o.patientId, breakGlassReason));
  }

  /** Active staff who can perform (technicians) or report (radiologists) examinations here. */
  async staffOptions(ctx: ClinicalCtx) {
    const hospitalId = ctx.scope.hospitalId;
    const withPerm = (code: string) =>
      this.prisma.staff.findMany({
        where: { hospitalId, status: 'ACTIVE', user: { status: 'ACTIVE', roles: { some: { hospitalId, revokedAt: null, role: { permissions: { some: { permission: { code } } } } } } } },
        select: { id: true, designation: true, user: { select: { fullName: true } } },
        orderBy: { user: { fullName: 'asc' } },
      });
    const [technicians, radiologists] = await Promise.all([withPerm('radiology.schedule.manage'), withPerm('radiology.report.write')]);
    const map = (r: Awaited<ReturnType<typeof withPerm>>) => r.map((s) => ({ staffId: s.id, fullName: s.user.fullName, designation: s.designation }));
    return { technicians: map(technicians), radiologists: map(radiologists) };
  }

  // ───────────── Scheduling and performing ─────────────

  private async assertStaff(tx: Tx, hospitalId: string, staffId: string | undefined, permission: string, label: string) {
    if (!staffId) return;
    const s = await tx.staff.findFirst({
      where: { id: staffId, hospitalId, status: 'ACTIVE', user: { roles: { some: { hospitalId, revokedAt: null, role: { permissions: { some: { permission: { code: permission } } } } } } } },
      select: { id: true },
    });
    if (!s) throw Errors.badRequest(`The chosen ${label} is not active radiology staff here`, 'STAFF_NOT_ELIGIBLE');
  }

  async schedule(ctx: ClinicalCtx, id: string, input: RadiologyScheduleInput) {
    requireStaff(ctx);
    return this.prisma.$transaction(async (tx) => {
      const o = await this.load(tx, ctx, id);
      if (!['ORDERED', 'SCHEDULED'].includes(o.status)) throw Errors.conflict('Only ordered or scheduled examinations can be (re)scheduled', 'INVALID_STATUS_TRANSITION');
      const start = new Date(input.scheduledAt);
      if (start.getTime() < Date.now() - 5 * 60_000) throw Errors.badRequest('Choose a time in the future', 'TIME_IN_PAST');
      await this.assertStaff(tx, ctx.scope.hospitalId, input.technicianStaffId, 'radiology.schedule.manage', 'technician');
      await this.assertStaff(tx, ctx.scope.hospitalId, input.radiologistStaffId, 'radiology.report.write', 'radiologist');
      const end = new Date(start.getTime() + o.durationMinutes * 60_000);
      // One examination per modality at a time in this hospital (one machine per modality until rooms are modelled).
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`radiology:${ctx.scope.hospitalId}:${o.modality}`}))`;
      const nearby = await tx.radiologyOrder.findMany({
        where: { hospitalId: ctx.scope.hospitalId, modality: o.modality, id: { not: id }, status: { in: ['SCHEDULED', 'IN_PROGRESS'] }, scheduledAt: { lt: end, gte: new Date(start.getTime() - 480 * 60_000) } },
        select: { orderNumber: true, scheduledAt: true, durationMinutes: true },
      });
      const clashes = nearby.filter((x) => x.scheduledAt && x.scheduledAt.getTime() + x.durationMinutes * 60_000 > start.getTime());
      if (clashes.length) {
        if (!input.overrideReason) {
          throw Errors.conflict(`The ${o.modality.toLowerCase()} slot is taken by ${clashes.map((c) => c.orderNumber).join(', ')}`, 'SLOT_CONFLICT');
        }
        if (o.priority === 'ROUTINE') throw Errors.conflict('Only urgent or STAT examinations can be fitted into an occupied slot', 'OVERRIDE_NOT_ALLOWED');
      }
      const overrideReason = clashes.length ? input.overrideReason! : null;
      await tx.radiologyOrder.update({
        where: { id },
        data: {
          status: 'SCHEDULED',
          scheduledAt: start,
          scheduleOverrideReason: overrideReason,
          ...(input.technicianStaffId ? { technicianStaffId: input.technicianStaffId } : {}),
          ...(input.radiologistStaffId ? { radiologistStaffId: input.radiologistStaffId } : {}),
        },
      });
      await clinicalEvent(
        this.audit,
        tx,
        ctx,
        overrideReason ? 'radiology.schedule.override' : 'radiology.scheduled',
        'RadiologyOrder',
        id,
        { orderNumber: o.orderNumber, scheduledAt: start.toISOString(), overrode: clashes.map((c) => c.orderNumber).join(',') || null },
        { eventType: 'radiology.order.scheduled', payload: { orderId: id, orderNumber: o.orderNumber, scheduledAt: start.toISOString(), patientId: o.patientId } },
      );
      return this.view(await this.load(tx, ctx, id), 'staff');
    });
  }

  async setPriority(ctx: ClinicalCtx, id: string, input: RadiologyPriorityInput) {
    requireAny(ctx, 'radiology.schedule.manage', 'investigation.order');
    const staffId = requireStaff(ctx);
    return this.prisma.$transaction(async (tx) => {
      const o = await this.load(tx, ctx, id);
      if (!has(ctx, 'radiology.schedule.manage') && o.orderedByStaffId !== staffId) throw Errors.forbidden('Only the ordering doctor or radiology can change the priority', 'NOT_ORDERING_DOCTOR');
      if (['VERIFIED', 'CANCELLED'].includes(o.status)) throw Errors.conflict('This examination is closed', 'INVALID_STATUS_TRANSITION');
      if (o.priority === input.priority) throw Errors.badRequest('The priority is already set to that', 'NO_CHANGES');
      await tx.radiologyOrder.update({ where: { id }, data: { priority: input.priority, priorityReason: input.reason } });
      await clinicalEvent(this.audit, tx, ctx, 'radiology.priority.changed', 'RadiologyOrder', id, { orderNumber: o.orderNumber, from: o.priority, to: input.priority });
      return this.view(await this.load(tx, ctx, id), this.isRadiologyStaff(ctx) ? 'staff' : 'clinician');
    });
  }

  async start(ctx: ClinicalCtx, id: string, input: RadiologyStartInput) {
    const staffId = requireStaff(ctx);
    return this.prisma.$transaction(async (tx) => {
      const o = await this.load(tx, ctx, id);
      await this.assertStaff(tx, ctx.scope.hospitalId, input.technicianStaffId, 'radiology.schedule.manage', 'technician');
      const moved = await tx.radiologyOrder.updateMany({
        where: { id, status: { in: ['ORDERED', 'SCHEDULED'] } },
        data: { status: 'IN_PROGRESS', startedAt: new Date(), technicianStaffId: input.technicianStaffId ?? o.technicianStaffId ?? staffId, scheduledAt: o.scheduledAt ?? new Date() },
      });
      if (moved.count === 0) throw Errors.conflict('Only ordered or scheduled examinations can be started', 'INVALID_STATUS_TRANSITION');
      await clinicalEvent(this.audit, tx, ctx, 'radiology.started', 'RadiologyOrder', id, { orderNumber: o.orderNumber });
      return this.view(await this.load(tx, ctx, id), 'staff');
    });
  }

  async complete(ctx: ClinicalCtx, id: string) {
    requireStaff(ctx);
    return this.prisma.$transaction(async (tx) => {
      const o = await this.load(tx, ctx, id);
      const moved = await tx.radiologyOrder.updateMany({ where: { id, status: 'IN_PROGRESS' }, data: { status: 'COMPLETED', completedAt: new Date() } });
      if (moved.count === 0) throw Errors.conflict('Only an examination in progress can be completed', 'INVALID_STATUS_TRANSITION');
      await clinicalEvent(this.audit, tx, ctx, 'radiology.performed', 'RadiologyOrder', id, { orderNumber: o.orderNumber }, { eventType: 'radiology.order.performed', payload: { orderId: id } });
      return this.view(await this.load(tx, ctx, id), 'staff');
    });
  }

  // ───────────── Reports ─────────────

  async saveReport(ctx: ClinicalCtx, id: string, input: RadiologyReportInput) {
    const staffId = requireStaff(ctx);
    return this.prisma.$transaction(async (tx) => {
      const o = await this.load(tx, ctx, id);
      if (!['COMPLETED', 'REPORTED'].includes(o.status)) throw Errors.conflict('A report can be written once the examination is completed', 'INVALID_STATUS_TRANSITION');
      const current = o.reports.find((r) => r.version === o.reportVersion);
      if (current?.status === 'FINAL') throw Errors.conflict('This report is final; issue a correction', 'REPORT_FINAL');
      const data = {
        findings: input.findings ?? current?.findings ?? null,
        impression: input.impression ?? current?.impression ?? null,
        ...(input.submit ? { status: 'SUBMITTED' as const, submittedAt: new Date() } : {}),
      };
      if (input.submit && !data.impression?.trim()) throw Errors.badRequest('An impression is required to submit', 'IMPRESSION_REQUIRED');
      if (current) await tx.radiologyReport.update({ where: { id: current.id }, data });
      else await tx.radiologyReport.create({ data: { ...data, orderId: id, version: o.reportVersion, authorStaffId: staffId } });
      if (input.submit) await tx.radiologyOrder.update({ where: { id }, data: { status: 'REPORTED', radiologistStaffId: o.radiologistStaffId ?? staffId } });
      await clinicalEvent(this.audit, tx, ctx, input.submit ? 'radiology.report.submitted' : 'radiology.report.saved', 'RadiologyOrder', id, { orderNumber: o.orderNumber, version: o.reportVersion });
      return this.view(await this.load(tx, ctx, id), 'staff');
    });
  }

  /** Verification signs the report and releases it to the ordering doctor and the patient portal. */
  async verify(ctx: ClinicalCtx, id: string) {
    const staffId = requireStaff(ctx);
    return this.prisma.$transaction(async (tx) => {
      const o = await this.load(tx, ctx, id);
      const current = o.reports.find((r) => r.version === o.reportVersion);
      if (o.status !== 'REPORTED' || current?.status !== 'SUBMITTED') throw Errors.conflict('Only a submitted report can be verified', 'INVALID_STATUS_TRANSITION');
      const now = new Date();
      await tx.radiologyReport.update({ where: { id: current.id }, data: { status: 'FINAL', verifiedById: staffId, verifiedAt: now } });
      const reportNumber = o.reportNumber ?? (await nextReadableId(tx, 'RADIOLOGY_REPORT'));
      const moved = await tx.radiologyOrder.updateMany({
        where: { id, status: 'REPORTED', reportVersion: o.reportVersion },
        data: { status: 'VERIFIED', verifiedAt: now, releasedVersion: o.reportVersion, reportNumber },
      });
      if (moved.count === 0) throw Errors.conflict('The examination changed while you were working; reload and try again', 'STATUS_CHANGED');
      await clinicalEvent(
        this.audit,
        tx,
        ctx,
        'radiology.report.verified',
        'RadiologyOrder',
        id,
        { orderNumber: o.orderNumber, reportNumber, version: o.reportVersion, patientId: o.patientId },
        { eventType: 'radiology.report.verified', payload: { orderId: id, reportNumber, patientId: o.patientId, doctorStaffId: o.orderedByStaffId } },
      );
      return this.view(await this.load(tx, ctx, id), 'staff');
    });
  }

  async correct(ctx: ClinicalCtx, id: string, input: CorrectionInput) {
    const staffId = requireStaff(ctx);
    return this.prisma.$transaction(async (tx) => {
      const o = await this.load(tx, ctx, id);
      if (o.status !== 'VERIFIED') throw Errors.conflict('Only a verified report can be corrected', 'INVALID_STATUS_TRANSITION');
      const prev = o.reports.find((r) => r.version === o.reportVersion)!;
      const next = o.reportVersion + 1;
      const moved = await tx.radiologyOrder.updateMany({ where: { id, status: 'VERIFIED', reportVersion: o.reportVersion }, data: { status: 'COMPLETED', reportVersion: next } });
      if (moved.count === 0) throw Errors.conflict('The examination changed while you were working; reload and try again', 'STATUS_CHANGED');
      await tx.radiologyReport.create({ data: { orderId: id, version: next, findings: prev.findings, impression: prev.impression, correctionReason: input.reason, authorStaffId: staffId } });
      await clinicalEvent(
        this.audit,
        tx,
        ctx,
        'radiology.report.correction_started',
        'RadiologyOrder',
        id,
        { orderNumber: o.orderNumber, fromVersion: o.reportVersion, toVersion: next },
        { eventType: 'radiology.report.corrected', payload: { orderId: id, version: next } },
      );
      return this.view(await this.load(tx, ctx, id), 'staff');
    });
  }

  async cancel(ctx: ClinicalCtx, id: string, input: InvestigationCancelInput) {
    requireAny(ctx, 'investigation.order', 'radiology.schedule.manage');
    const staffId = requireStaff(ctx);
    return this.prisma.$transaction(async (tx) => {
      const o = await this.load(tx, ctx, id);
      if (!has(ctx, 'radiology.schedule.manage') && o.orderedByStaffId !== staffId) throw Errors.forbidden('Only the ordering doctor or radiology can cancel this examination', 'NOT_ORDERING_DOCTOR');
      const moved = await tx.radiologyOrder.updateMany({ where: { id, status: { in: ['ORDERED', 'SCHEDULED'] } }, data: { status: 'CANCELLED', cancelledAt: new Date(), cancelReason: input.reason } });
      if (moved.count === 0) throw Errors.conflict('An examination that has started cannot be cancelled', 'INVALID_STATUS_TRANSITION');
      await clinicalEvent(this.audit, tx, ctx, 'radiology.cancelled', 'RadiologyOrder', id, { orderNumber: o.orderNumber });
      return this.view(await this.load(tx, ctx, id), this.isRadiologyStaff(ctx) ? 'staff' : 'clinician');
    });
  }

  async review(ctx: ClinicalCtx, id: string) {
    const staffId = requireStaff(ctx);
    return this.prisma.$transaction(async (tx) => {
      const o = await this.load(tx, ctx, id);
      if (o.orderedByStaffId !== staffId && !(await this.care.hasCareRelationship(staffId, ctx.scope.hospitalId, o.patientId, tx))) {
        throw Errors.forbidden('You have no care relationship with this patient here', 'CARE_RELATIONSHIP_REQUIRED');
      }
      if (o.releasedVersion === null) throw Errors.conflict('There is no verified report to review yet', 'NOTHING_TO_REVIEW');
      await tx.radiologyOrder.update({ where: { id }, data: { reviewedAt: new Date(), reviewedById: staffId } });
      await clinicalEvent(this.audit, tx, ctx, 'radiology.report.reviewed', 'RadiologyOrder', id, { orderNumber: o.orderNumber, patientId: o.patientId });
      return this.view(await this.load(tx, ctx, id), 'clinician');
    });
  }

  // ───────────── Attachments ─────────────

  async attach(ctx: ClinicalCtx, id: string, file: UploadedFile | undefined) {
    requireAny(ctx, 'radiology.schedule.manage', 'radiology.report.write');
    const staffId = requireStaff(ctx);
    if (!file) throw Errors.badRequest('Choose a file to upload', 'FILE_REQUIRED');
    const ext = ATTACHMENT_TYPES[file.mimetype];
    if (!ext) throw Errors.badRequest('Upload a PDF, JPEG, PNG or DICOM file', 'FILE_TYPE_NOT_ALLOWED');
    if (file.size > this.config.ATTACHMENT_MAX_MB * 1024 * 1024) throw Errors.badRequest(`Files must be at most ${this.config.ATTACHMENT_MAX_MB} MB`, 'FILE_TOO_LARGE');
    if (!sniffType(file.buffer, file.mimetype)) throw Errors.badRequest('The file contents do not match its type', 'FILE_TYPE_MISMATCH');
    const o = await this.load(this.prisma, ctx, id);
    if (!['IN_PROGRESS', 'COMPLETED', 'REPORTED', 'VERIFIED'].includes(o.status)) throw Errors.conflict('Attach files once the examination has started', 'INVALID_STATUS_TRANSITION');
    const stored = await this.storage.put('radiology', file.buffer);
    const name = file.originalname.replace(/[^\w.\- ]+/g, '_').slice(0, 120) || `attachment.${ext}`;
    return this.prisma.$transaction(async (tx) => {
      const a = await tx.radiologyAttachment.create({
        data: { orderId: id, fileName: name, contentType: file.mimetype, sizeBytes: stored.size, sha256: stored.sha256, storageKey: stored.key, uploadedById: staffId },
      });
      await clinicalEvent(this.audit, tx, ctx, 'radiology.attachment.added', 'RadiologyAttachment', a.id, { orderId: id, contentType: file.mimetype, sizeBytes: stored.size });
      return this.view(await this.load(tx, ctx, id), 'staff');
    });
  }

  /** Streams an attachment after the same access check as the order. Every download is audited. */
  async download(ctx: ClinicalCtx, attachmentId: string, breakGlassReason?: string) {
    const a = await this.prisma.radiologyAttachment.findFirst({ where: { id: attachmentId, order: { hospitalId: ctx.scope.hospitalId } }, include: { order: { select: { patientId: true } } } });
    if (!a) throw Errors.notFound('Attachment');
    await this.assertView(ctx, a.order.patientId, breakGlassReason);
    const stream = await this.storage.open(a.storageKey);
    if (!stream) throw Errors.notFound('Attachment file');
    await this.audit.record({
      actorType: 'USER',
      actorUserId: ctx.auth.userId,
      action: 'document.downloaded',
      entityType: 'RadiologyAttachment',
      entityId: a.id,
      hospitalId: ctx.scope.hospitalId,
      organizationId: ctx.scope.organizationId,
      accessVia: ctx.scope.via,
      metadata: { orderId: a.orderId },
    });
    return { stream, fileName: a.fileName, contentType: a.contentType, size: a.sizeBytes };
  }
}
