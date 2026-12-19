import { Injectable } from '@nestjs/common';
import { nextReadableId, Prisma } from '@lumio/db';
import type { AdmissionQuery, AdmissionRequestInput, AdmitInput, BedBoardQuery, BedsCreateInput, BedStatusInput, TransferBedInput, WardInput, WardUpdateInput } from '@lumio/validation';
import { AuditService } from '../audit/audit.service';
import { Errors } from '../common/http/app-exception';
import { PrismaService } from '../common/prisma/prisma.service';
import { clinicalEvent } from '../clinical/events';
import { has, num, requireAny, requireStaff, type ClinicalCtx, type Db, type Tx } from '../clinical/context';
import { hospitalToday } from '../pharmacy/inventory.service';

const isUnique = (e: unknown) => e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002';
/** Exclusion-constraint violation (overlapping bed stays) surfaces as a raw 23P01. */
const isOverlap = (e: unknown) => String((e as { message?: string })?.message ?? '').includes('bed_allocations_no_overlap');
const PERSON = { select: { id: true, user: { select: { fullName: true } } } } as const;
export const LIVE: Array<'REQUESTED' | 'ADMITTED' | 'DISCHARGE_APPROVED'> = ['REQUESTED', 'ADMITTED', 'DISCHARGE_APPROVED'];
export const IN_BED: Array<'ADMITTED' | 'DISCHARGE_APPROVED'> = ['ADMITTED', 'DISCHARGE_APPROVED'];

export const ADMISSION_INCLUDE = {
  patient: { select: { id: true, globalPatientId: true, fullName: true, dateOfBirth: true, gender: true } },
  department: { select: { id: true, name: true } },
  attendingDoctor: PERSON,
  requestedBy: PERSON,
  admittedBy: PERSON,
  dischargeApprovedBy: PERSON,
  dischargedBy: PERSON,
  cancelledBy: PERSON,
  visit: { select: { id: true, visitNumber: true } },
  sourceVisit: { select: { id: true, visitNumber: true } },
  bedAllocations: { include: { bed: { include: { ward: { select: { id: true, name: true, code: true } } } }, allocatedBy: PERSON }, orderBy: { startAt: 'asc' } },
  nursingAssignments: { where: { endAt: null }, include: { nurse: PERSON } },
  dischargeSummary: { select: { status: true, finalizedAt: true, releasedToPatient: true } },
} satisfies Prisma.AdmissionInclude;
type AdmissionRow = Prisma.AdmissionGetPayload<{ include: typeof ADMISSION_INCLUDE }>;

const day = (d: Date) => d.toISOString().slice(0, 10);
/** Bed days charged for a stay: every started 24 hours, at least one. */
export const bedDays = (start: Date, end: Date) => Math.max(1, Math.ceil((end.getTime() - start.getTime()) / 86_400_000));

export function toAdmissionView(a: AdmissionRow) {
  const current = a.bedAllocations.find((b) => b.endAt === null) ?? null;
  return {
    id: a.id,
    admissionNumber: a.admissionNumber,
    status: a.status,
    patient: { ...a.patient, dateOfBirth: day(a.patient.dateOfBirth) },
    department: a.department,
    attendingDoctor: { staffId: a.attendingDoctor.id, fullName: a.attendingDoctor.user.fullName },
    reason: a.reason,
    provisionalDiagnosis: a.provisionalDiagnosis,
    visit: a.visit,
    sourceVisit: a.sourceVisit,
    requestedBy: a.requestedBy.user.fullName,
    requestedAt: a.requestedAt.toISOString(),
    admittedBy: a.admittedBy?.user.fullName ?? null,
    admittedAt: a.admittedAt?.toISOString() ?? null,
    dischargeApprovedBy: a.dischargeApprovedBy?.user.fullName ?? null,
    dischargeApprovedAt: a.dischargeApprovedAt?.toISOString() ?? null,
    dischargedBy: a.dischargedBy?.user.fullName ?? null,
    dischargedAt: a.dischargedAt?.toISOString() ?? null,
    cancelReason: a.cancelReason,
    bed: current ? { bedId: current.bedId, code: current.bed.code, ward: current.bed.ward, since: current.startAt.toISOString(), dailyRate: num(current.dailyRate)! } : null,
    bedHistory: a.bedAllocations.map((b) => ({ id: b.id, bed: b.bed.code, ward: b.bed.ward.name, startAt: b.startAt.toISOString(), endAt: b.endAt?.toISOString() ?? null, dailyRate: num(b.dailyRate)!, reason: b.reason, by: b.allocatedBy.user.fullName })),
    nurses: a.nursingAssignments.map((n) => ({ assignmentId: n.id, staffId: n.nurse.id, fullName: n.nurse.user.fullName, since: n.startAt.toISOString() })),
    dischargeSummary: a.dischargeSummary ? { status: a.dischargeSummary.status, finalizedAt: a.dischargeSummary.finalizedAt?.toISOString() ?? null, releasedToPatient: a.dischargeSummary.releasedToPatient } : null,
  };
}

/** Wards, beds and the admission lifecycle: request → admit to a bed → transfer → approve discharge → discharge. */
@Injectable()
export class AdmissionsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
  ) {}

  // ───────────── Wards and beds ─────────────

  async wards(ctx: ClinicalCtx) {
    requireAny(ctx, 'admission.read', 'bed.manage');
    const wards = await this.prisma.ward.findMany({ where: { hospitalId: ctx.scope.hospitalId }, include: { beds: { select: { status: true, isActive: true } } }, orderBy: { code: 'asc' } });
    return wards.map((w) => {
      const beds = w.beds.filter((b) => b.isActive);
      const count = (s: string) => beds.filter((b) => b.status === s).length;
      return { id: w.id, code: w.code, name: w.name, type: w.type, floor: w.floor, dailyRate: num(w.dailyRate)!, isActive: w.isActive, beds: beds.length, available: count('AVAILABLE'), occupied: count('OCCUPIED'), cleaning: count('CLEANING'), maintenance: count('MAINTENANCE') };
    });
  }

  async createWard(ctx: ClinicalCtx, input: WardInput) {
    requireAny(ctx, 'bed.manage');
    return this.prisma.$transaction(async (tx) => {
      try {
        const w = await tx.ward.create({ data: { ...input, hospitalId: ctx.scope.hospitalId } });
        await clinicalEvent(this.audit, tx, ctx, 'ipd.ward.created', 'Ward', w.id, { code: w.code, dailyRate: input.dailyRate });
        return { ...w, dailyRate: num(w.dailyRate)! };
      } catch (e) {
        if (isUnique(e)) throw Errors.conflict('A ward with this code already exists', 'CODE_TAKEN');
        throw e;
      }
    });
  }

  async updateWard(ctx: ClinicalCtx, id: string, input: WardUpdateInput) {
    requireAny(ctx, 'bed.manage');
    return this.prisma.$transaction(async (tx) => {
      const w = await tx.ward.findFirst({ where: { id, hospitalId: ctx.scope.hospitalId } });
      if (!w) throw Errors.notFound('Ward');
      if (input.isActive === false && (await tx.bed.count({ where: { wardId: id, status: 'OCCUPIED' } }))) throw Errors.conflict('Patients are still in this ward', 'WARD_OCCUPIED');
      const u = await tx.ward.update({ where: { id }, data: input });
      await clinicalEvent(this.audit, tx, ctx, 'ipd.ward.updated', 'Ward', id, { rateFrom: num(w.dailyRate), rateTo: num(u.dailyRate), isActive: u.isActive });
      return { ...u, dailyRate: num(u.dailyRate)! };
    });
  }

  async addBeds(ctx: ClinicalCtx, wardId: string, input: BedsCreateInput) {
    requireAny(ctx, 'bed.manage');
    return this.prisma.$transaction(async (tx) => {
      const w = await tx.ward.findFirst({ where: { id: wardId, hospitalId: ctx.scope.hospitalId } });
      if (!w) throw Errors.notFound('Ward');
      try {
        await tx.bed.createMany({ data: input.codes.map((code) => ({ code, wardId, hospitalId: ctx.scope.hospitalId })) });
      } catch (e) {
        if (isUnique(e)) throw Errors.conflict('One of these bed codes already exists in the ward', 'CODE_TAKEN');
        throw e;
      }
      await clinicalEvent(this.audit, tx, ctx, 'ipd.beds.added', 'Ward', wardId, { count: input.codes.length });
      return tx.bed.findMany({ where: { wardId }, orderBy: { code: 'asc' } });
    });
  }

  /** Housekeeping and maintenance. OCCUPIED is set only by admitting or transferring. */
  async setBedStatus(ctx: ClinicalCtx, bedId: string, input: BedStatusInput) {
    requireAny(ctx, 'bed.manage', 'admission.manage', 'nursing.observation.write');
    if ((input.status === 'MAINTENANCE' || input.isActive !== undefined) && !has(ctx, 'bed.manage')) throw Errors.forbidden('Only bed managers can take beds out of service', 'BED_MANAGE_REQUIRED');
    return this.prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM beds WHERE id = ${bedId}::uuid FOR UPDATE`;
      const b = await tx.bed.findFirst({ where: { id: bedId, hospitalId: ctx.scope.hospitalId } });
      if (!b) throw Errors.notFound('Bed');
      if (b.status === 'OCCUPIED') throw Errors.conflict('A patient is in this bed; transfer or discharge them first', 'BED_OCCUPIED');
      const u = await tx.bed.update({ where: { id: bedId }, data: { status: input.status, statusChangedAt: new Date(), ...(input.isActive !== undefined ? { isActive: input.isActive } : {}) } });
      await clinicalEvent(this.audit, tx, ctx, 'ipd.bed.status', 'Bed', bedId, { from: b.status, to: u.status });
      return u;
    });
  }

  /** Every bed with its live state and occupant. */
  async bedBoard(ctx: ClinicalCtx, q: BedBoardQuery) {
    requireAny(ctx, 'admission.read', 'bed.manage');
    const beds = await this.prisma.bed.findMany({
      where: { hospitalId: ctx.scope.hospitalId, ...(q.wardId ? { wardId: q.wardId } : {}), ...(q.includeInactive ? {} : { isActive: true, ward: { isActive: true } }) },
      include: {
        ward: { select: { id: true, code: true, name: true, type: true, dailyRate: true } },
        allocations: { where: { endAt: null }, include: { admission: { select: { id: true, admissionNumber: true, status: true, patient: { select: { fullName: true, globalPatientId: true, gender: true, dateOfBirth: true } }, attendingDoctor: PERSON } } } },
      },
      orderBy: [{ ward: { code: 'asc' } }, { code: 'asc' }],
    });
    return beds.map((b) => {
      const a = b.allocations[0]?.admission;
      return {
        id: b.id, code: b.code, status: b.status, isActive: b.isActive, statusChangedAt: b.statusChangedAt.toISOString(),
        ward: { ...b.ward, dailyRate: num(b.ward.dailyRate)! },
        occupant: a ? { admissionId: a.id, admissionNumber: a.admissionNumber, status: a.status, patient: { ...a.patient, dateOfBirth: day(a.patient.dateOfBirth) }, attendingDoctor: a.attendingDoctor.user.fullName, since: b.allocations[0]!.startAt.toISOString() } : null,
      };
    });
  }

  // ───────────── Admissions ─────────────

  async list(ctx: ClinicalCtx, q: AdmissionQuery) {
    requireAny(ctx, 'admission.read');
    const statuses = q.status === 'current' ? LIVE : q.status === 'all' ? undefined : [q.status];
    const search = q.q ? { OR: [{ fullName: { contains: q.q, mode: 'insensitive' as const } }, { globalPatientId: { contains: q.q.toUpperCase() } }] } : undefined;
    const rows = await this.prisma.admission.findMany({
      where: {
        hospitalId: ctx.scope.hospitalId,
        ...(statuses ? { status: { in: statuses } } : {}),
        ...(search ? { patient: search } : {}),
        ...(q.wardId ? { bedAllocations: { some: { endAt: null, bed: { wardId: q.wardId } } } } : {}),
        ...(q.mine && ctx.staffId ? { OR: [{ attendingDoctorStaffId: ctx.staffId }, { nursingAssignments: { some: { nurseStaffId: ctx.staffId, endAt: null } } }] } : {}),
      },
      include: ADMISSION_INCLUDE,
      orderBy: { requestedAt: 'desc' },
      take: q.limit,
    });
    return rows.map(toAdmissionView);
  }

  async get(ctx: ClinicalCtx, id: string) {
    requireAny(ctx, 'admission.read');
    return toAdmissionView(await this.load(this.prisma, ctx, id));
  }

  async load(db: Db, ctx: ClinicalCtx, id: string) {
    const a = await db.admission.findFirst({ where: { id, hospitalId: ctx.scope.hospitalId }, include: ADMISSION_INCLUDE });
    if (!a) throw Errors.notFound('Admission');
    return a;
  }

  private async lockAdmission(tx: Tx, ctx: ClinicalCtx, id: string) {
    await tx.$queryRaw`SELECT id FROM admissions WHERE id = ${id}::uuid FOR UPDATE`;
    return this.load(tx, ctx, id);
  }

  async request(ctx: ClinicalCtx, input: AdmissionRequestInput) {
    requireAny(ctx, 'admission.manage');
    const staffId = requireStaff(ctx);
    const hospitalId = ctx.scope.hospitalId;
    return this.prisma.$transaction(async (tx) => {
      const patient = await tx.patient.findUnique({ where: { id: input.patientId }, select: { id: true, status: true } });
      if (!patient) throw Errors.notFound('Patient');
      if (patient.status === 'MERGED') throw Errors.conflict('This record was merged into another patient; admit the surviving record', 'PATIENT_MERGED');
      const attendingId = input.attendingDoctorStaffId ?? staffId;
      const doctor = await tx.staff.findFirst({ where: { id: attendingId, hospitalId, status: 'ACTIVE', doctorProfile: { isNot: null } }, include: { departments: { where: { isPrimary: true }, select: { departmentId: true } } } });
      if (!doctor) throw Errors.badRequest(input.attendingDoctorStaffId ? 'Choose an active doctor of this hospital as the attending doctor' : 'Choose the attending doctor', 'ATTENDING_DOCTOR_REQUIRED');
      const departmentId = input.departmentId ?? doctor.departments[0]?.departmentId;
      if (!departmentId || !(await tx.department.findFirst({ where: { id: departmentId, hospitalId, isActive: true } }))) throw Errors.badRequest('Choose the admitting department', 'DEPARTMENT_REQUIRED');
      if (input.sourceVisitId && !(await tx.visit.findFirst({ where: { id: input.sourceVisitId, hospitalId, patientId: input.patientId } }))) throw Errors.badRequest('That visit is not this patient’s visit here', 'VISIT_PATIENT_MISMATCH');
      try {
        const a = await tx.admission.create({
          data: {
            admissionNumber: await nextReadableId(tx, 'ADMISSION'),
            hospitalId, patientId: input.patientId, departmentId, attendingDoctorStaffId: attendingId,
            sourceVisitId: input.sourceVisitId ?? null, reason: input.reason, provisionalDiagnosis: input.provisionalDiagnosis ?? null, requestedById: staffId,
          },
        });
        await clinicalEvent(this.audit, tx, ctx, 'admission.requested', 'Admission', a.id, { patientId: input.patientId, attendingDoctorStaffId: attendingId }, { eventType: 'admission.requested', payload: { admissionId: a.id } });
        return toAdmissionView(await this.load(tx, ctx, a.id));
      } catch (e) {
        if (isUnique(e)) throw Errors.conflict('This patient already has an open admission here', 'ALREADY_ADMITTED');
        throw e;
      }
    });
  }

  /** Allocates a free bed and opens the inpatient visit that orders and charges attach to. */
  async admit(ctx: ClinicalCtx, id: string, input: AdmitInput) {
    requireAny(ctx, 'admission.manage');
    const staffId = requireStaff(ctx);
    const hospitalId = ctx.scope.hospitalId;
    try {
      return await this.prisma.$transaction(async (tx) => {
        const a = await this.lockAdmission(tx, ctx, id);
        if (a.status !== 'REQUESTED') throw Errors.conflict('Only a requested admission can be admitted', 'INVALID_STATUS_TRANSITION');
        const bed = await this.lockFreeBed(tx, hospitalId, input.bedId);
        const now = new Date();
        const visit = await tx.visit.create({
          data: { visitNumber: await nextReadableId(tx, 'VISIT'), hospitalId, patientId: a.patientId, departmentId: a.departmentId, doctorStaffId: a.attendingDoctorStaffId, type: 'IPD', queueDate: new Date(`${await hospitalToday(tx, hospitalId)}T00:00:00Z`), tokenNumber: 0, checkedInAt: now, checkedInById: staffId },
        });
        await tx.bedAllocation.create({ data: { hospitalId, admissionId: id, bedId: bed.id, startAt: now, dailyRate: bed.ward.dailyRate, allocatedById: staffId, reason: 'Admission' } });
        await tx.bed.update({ where: { id: bed.id }, data: { status: 'OCCUPIED', statusChangedAt: now } });
        await tx.admission.update({ where: { id }, data: { status: 'ADMITTED', admittedAt: now, admittedById: staffId, visitId: visit.id } });
        await clinicalEvent(this.audit, tx, ctx, 'admission.admitted', 'Admission', id, { bedId: bed.id, visitId: visit.id }, { eventType: 'admission.created', payload: { admissionId: id, bedId: bed.id, visitId: visit.id } });
        await tx.transactionalOutbox.create({ data: { eventType: 'bed.allocated', aggregateType: 'Bed', aggregateId: bed.id, hospitalId, payload: { admissionId: id, bedId: bed.id } } });
        return toAdmissionView(await this.load(tx, ctx, id));
      });
    } catch (e) {
      if (isUnique(e) || isOverlap(e)) throw Errors.conflict('That bed was just taken; choose another', 'BED_NOT_AVAILABLE');
      throw e;
    }
  }

  private async lockFreeBed(tx: Tx, hospitalId: string, bedId: string) {
    await tx.$queryRaw`SELECT id FROM beds WHERE id = ${bedId}::uuid FOR UPDATE`;
    const bed = await tx.bed.findFirst({ where: { id: bedId, hospitalId }, include: { ward: true } });
    if (!bed) throw Errors.notFound('Bed');
    if (!bed.isActive || !bed.ward.isActive || bed.status !== 'AVAILABLE') throw Errors.conflict(`Bed ${bed.code} is not available (${bed.status.toLowerCase()})`, 'BED_NOT_AVAILABLE');
    return bed;
  }

  async transfer(ctx: ClinicalCtx, id: string, input: TransferBedInput) {
    requireAny(ctx, 'admission.manage');
    const staffId = requireStaff(ctx);
    const hospitalId = ctx.scope.hospitalId;
    try {
      return await this.prisma.$transaction(async (tx) => {
        const a = await this.lockAdmission(tx, ctx, id);
        if (!IN_BED.includes(a.status as (typeof IN_BED)[number])) throw Errors.conflict('Only an admitted patient can change beds', 'ADMISSION_NOT_ACTIVE');
        const current = a.bedAllocations.find((b) => b.endAt === null);
        if (current?.bedId === input.bedId) throw Errors.badRequest('The patient is already in this bed', 'SAME_BED');
        const bed = await this.lockFreeBed(tx, hospitalId, input.bedId);
        const now = new Date();
        if (current) {
          await tx.bedAllocation.update({ where: { id: current.id }, data: { endAt: now, endedById: staffId } });
          await tx.bed.update({ where: { id: current.bedId }, data: { status: 'CLEANING', statusChangedAt: now } });
        }
        await tx.bedAllocation.create({ data: { hospitalId, admissionId: id, bedId: bed.id, startAt: now, dailyRate: bed.ward.dailyRate, allocatedById: staffId, reason: input.reason } });
        await tx.bed.update({ where: { id: bed.id }, data: { status: 'OCCUPIED', statusChangedAt: now } });
        await clinicalEvent(this.audit, tx, ctx, 'admission.bed_transfer', 'Admission', id, { fromBedId: current?.bedId ?? null, toBedId: bed.id }, { eventType: 'bed.allocated', payload: { admissionId: id, bedId: bed.id, fromBedId: current?.bedId ?? null } });
        return toAdmissionView(await this.load(tx, ctx, id));
      });
    } catch (e) {
      if (isUnique(e) || isOverlap(e)) throw Errors.conflict('That bed was just taken; choose another', 'BED_NOT_AVAILABLE');
      throw e;
    }
  }

  async cancel(ctx: ClinicalCtx, id: string, reason: string) {
    requireAny(ctx, 'admission.manage');
    const staffId = requireStaff(ctx);
    return this.prisma.$transaction(async (tx) => {
      const a = await this.lockAdmission(tx, ctx, id);
      if (a.status !== 'REQUESTED') throw Errors.conflict('Only a request that has not been admitted can be cancelled', 'INVALID_STATUS_TRANSITION');
      await tx.admission.update({ where: { id }, data: { status: 'CANCELLED', cancelledAt: new Date(), cancelledById: staffId, cancelReason: reason } });
      await clinicalEvent(this.audit, tx, ctx, 'admission.cancelled', 'Admission', id, {});
      return toAdmissionView(await this.load(tx, ctx, id));
    });
  }

  /** The attending doctor approves discharge once the discharge summary is signed. */
  async approveDischarge(ctx: ClinicalCtx, id: string) {
    requireAny(ctx, 'admission.discharge.approve');
    const staffId = requireStaff(ctx);
    return this.prisma.$transaction(async (tx) => {
      const a = await this.lockAdmission(tx, ctx, id);
      if (a.attendingDoctorStaffId !== staffId) throw Errors.forbidden('Only the attending doctor can approve this discharge', 'NOT_ATTENDING_DOCTOR');
      if (a.status !== 'ADMITTED') throw Errors.conflict('Only an admitted patient can be approved for discharge', 'INVALID_STATUS_TRANSITION');
      if (a.dischargeSummary?.status !== 'FINAL') throw Errors.conflict('Sign the discharge summary before approving discharge', 'DISCHARGE_SUMMARY_REQUIRED');
      await tx.admission.update({ where: { id }, data: { status: 'DISCHARGE_APPROVED', dischargeApprovedAt: new Date(), dischargeApprovedById: staffId } });
      await clinicalEvent(this.audit, tx, ctx, 'admission.discharge_approved', 'Admission', id, {});
      return toAdmissionView(await this.load(tx, ctx, id));
    });
  }

  /**
   * Releases the bed (to cleaning), ends nursing assignments, stops the medication chart and closes the
   * inpatient visit. Billing is not a gate: unbilled charges and balances are reported back to the desk.
   */
  async discharge(ctx: ClinicalCtx, id: string) {
    requireAny(ctx, 'admission.manage');
    const staffId = requireStaff(ctx);
    const result = await this.prisma.$transaction(async (tx) => {
      const a = await this.lockAdmission(tx, ctx, id);
      if (a.status !== 'DISCHARGE_APPROVED') throw Errors.conflict('The attending doctor has not approved discharge yet', 'DISCHARGE_NOT_APPROVED');
      const now = new Date();
      const current = a.bedAllocations.find((b) => b.endAt === null);
      if (current) {
        await tx.bedAllocation.update({ where: { id: current.id }, data: { endAt: now, endedById: staffId } });
        await tx.bed.update({ where: { id: current.bedId }, data: { status: 'CLEANING', statusChangedAt: now } });
      }
      await tx.nursingAssignment.updateMany({ where: { admissionId: id, endAt: null }, data: { endAt: now } });
      await tx.medicationOrder.updateMany({ where: { admissionId: id, stoppedAt: null }, data: { stoppedAt: now, stoppedById: staffId, stopReason: 'Patient discharged' } });
      if (a.visitId) await tx.visit.update({ where: { id: a.visitId }, data: { status: 'COMPLETED', completedAt: now } });
      await tx.admission.update({ where: { id }, data: { status: 'DISCHARGED', dischargedAt: now, dischargedById: staffId } });
      await clinicalEvent(this.audit, tx, ctx, 'admission.discharged', 'Admission', id, { bedId: current?.bedId ?? null }, { eventType: 'patient.discharged', payload: { admissionId: id, patientId: a.patientId } });
      return toAdmissionView(await this.load(tx, ctx, id));
    });
    const invoices = result.visit ? await this.prisma.invoice.findMany({ where: { visitId: result.visit.id, status: { not: 'CANCELLED' } }, select: { invoiceNumber: true, status: true, total: true, amountPaid: true, amountRefunded: true } }) : [];
    return {
      ...result,
      billing: {
        invoices: invoices.map((i) => ({ invoiceNumber: i.invoiceNumber, status: i.status, balance: Math.round((Number(i.total) - Number(i.amountPaid) + Number(i.amountRefunded)) * 100) / 100 })),
        note: invoices.some((i) => i.status === 'FINALIZED') ? null : 'No finalized invoice for this stay yet; send the patient to billing.',
      },
    };
  }

  // ───────────── Patient portal ─────────────

  async portalAdmissions(patientId: string) {
    const rows = await this.prisma.admission.findMany({
      where: { patientId, status: { not: 'CANCELLED' } },
      include: { hospital: { select: { name: true } }, department: { select: { name: true } }, attendingDoctor: PERSON, bedAllocations: { include: { bed: { include: { ward: { select: { name: true } } } } }, orderBy: { startAt: 'asc' } }, dischargeSummary: true },
      orderBy: { requestedAt: 'desc' },
    });
    return rows.map((a) => {
      const s = a.dischargeSummary && a.dischargeSummary.status === 'FINAL' && a.dischargeSummary.releasedToPatient ? a.dischargeSummary : null;
      const cur = a.bedAllocations.find((b) => b.endAt === null);
      return {
        id: a.id, admissionNumber: a.admissionNumber, status: a.status, hospital: a.hospital.name, department: a.department.name, doctor: a.attendingDoctor.user.fullName,
        admittedAt: a.admittedAt?.toISOString() ?? null, dischargedAt: a.dischargedAt?.toISOString() ?? null,
        ward: cur ? `${cur.bed.ward.name} · bed ${cur.bed.code}` : null,
        dischargeSummary: s ? { finalDiagnosis: s.finalDiagnosis, courseInHospital: s.courseInHospital, conditionAtDischarge: s.conditionAtDischarge, dischargeMedications: s.dischargeMedications, followUpInstructions: s.followUpInstructions, signedAt: s.finalizedAt?.toISOString() ?? null } : null,
      };
    });
  }
}
