import { Injectable } from '@nestjs/common';
import { Prisma } from '@lumio/db';
import type { AdministrationInput, DischargeSummaryInput, MedicationOrderInput, NursingNoteInput, ObservationInput } from '@lumio/validation';
import { AuditService } from '../audit/audit.service';
import { Errors } from '../common/http/app-exception';
import { PrismaService } from '../common/prisma/prisma.service';
import { CareAccessService } from '../clinical/care-access.service';
import { clinicalEvent } from '../clinical/events';
import { has, num, requireAny, requireStaff, type ClinicalCtx, type Tx } from '../clinical/context';
import { localDate, zonedToUtc } from '../scheduling/time';
import { IN_BED } from './admissions.service';

const isUnique = (e: unknown) => e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002';
const PERSON = { select: { id: true, user: { select: { fullName: true } } } } as const;
const minuteOf = (hhmm: string) => Number(hhmm.slice(0, 2)) * 60 + Number(hhmm.slice(3, 5));
/** A scheduled dose not recorded this long after its time shows as overdue. */
const OVERDUE_AFTER_MIN = 60;

/** Inpatient chart: nurse assignments, observations, notes, the medication chart (MAR) and the discharge summary. */
@Injectable()
export class NursingService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly care: CareAccessService,
  ) {}

  private async admission(db: Tx | PrismaService, ctx: ClinicalCtx, id: string) {
    const a = await db.admission.findFirst({ where: { id, hospitalId: ctx.scope.hospitalId }, include: { hospital: { select: { timezone: true } } } });
    if (!a) throw Errors.notFound('Admission');
    return a;
  }

  private static active(a: { status: string }) {
    if (!IN_BED.includes(a.status as (typeof IN_BED)[number])) throw Errors.conflict('The patient is not currently admitted', 'ADMISSION_NOT_ACTIVE');
  }

  /** Writers must be caring for the patient now: the attending doctor, or an assigned nurse. */
  private async assertCaring(ctx: ClinicalCtx, patientId: string) {
    const staffId = requireStaff(ctx);
    if (!(await this.care.hasCareRelationship(staffId, ctx.scope.hospitalId, patientId))) {
      throw Errors.forbidden('You are not caring for this patient. Ask the ward in-charge to assign you.', 'NOT_ASSIGNED');
    }
    return staffId;
  }

  // ───────────── Assignments ─────────────

  async assign(ctx: ClinicalCtx, admissionId: string, nurseStaffId?: string) {
    requireAny(ctx, 'nursing.assign');
    const staffId = requireStaff(ctx);
    const nurseId = nurseStaffId ?? staffId;
    return this.prisma.$transaction(async (tx) => {
      const a = await this.admission(tx, ctx, admissionId);
      NursingService.active(a);
      const nurse = await tx.staff.findFirst({ where: { id: nurseId, hospitalId: ctx.scope.hospitalId, status: 'ACTIVE', user: { roles: { some: { hospitalId: ctx.scope.hospitalId, revokedAt: null, role: { code: 'NURSE' } } } } } });
      if (!nurse) throw Errors.badRequest('Choose an active nurse of this hospital', 'NOT_A_NURSE');
      try {
        const n = await tx.nursingAssignment.create({ data: { hospitalId: ctx.scope.hospitalId, admissionId, nurseStaffId: nurseId, assignedById: staffId } });
        await clinicalEvent(this.audit, tx, ctx, 'nursing.assigned', 'Admission', admissionId, { nurseStaffId: nurseId });
        return { assignmentId: n.id, nurseStaffId: nurseId, since: n.startAt.toISOString() };
      } catch (e) {
        if (isUnique(e)) throw Errors.conflict('This nurse is already assigned to the patient', 'ALREADY_ASSIGNED');
        throw e;
      }
    });
  }

  async unassign(ctx: ClinicalCtx, admissionId: string, assignmentId: string) {
    requireAny(ctx, 'nursing.assign');
    return this.prisma.$transaction(async (tx) => {
      await this.admission(tx, ctx, admissionId);
      const n = await tx.nursingAssignment.findFirst({ where: { id: assignmentId, admissionId, endAt: null } });
      if (!n) throw Errors.notFound('Assignment');
      await tx.nursingAssignment.update({ where: { id: n.id }, data: { endAt: new Date() } });
      await clinicalEvent(this.audit, tx, ctx, 'nursing.unassigned', 'Admission', admissionId, { nurseStaffId: n.nurseStaffId });
      return { ok: true };
    });
  }

  /** Nurses who can be assigned here. */
  async nurses(ctx: ClinicalCtx) {
    requireAny(ctx, 'nursing.assign');
    const rows = await this.prisma.staff.findMany({ where: { hospitalId: ctx.scope.hospitalId, status: 'ACTIVE', user: { roles: { some: { hospitalId: ctx.scope.hospitalId, revokedAt: null, role: { code: 'NURSE' } } } } }, include: { user: { select: { fullName: true } } }, orderBy: { user: { fullName: 'asc' } } });
    return rows.map((s) => ({ staffId: s.id, fullName: s.user.fullName }));
  }

  // ───────────── Chart ─────────────

  /** The whole inpatient chart. Reading it is a clinical read: care relationship or audited emergency access. */
  async chart(ctx: ClinicalCtx, admissionId: string, breakGlassReason?: string) {
    const a = await this.admission(this.prisma, ctx, admissionId);
    const mode = await this.care.assertRead(ctx, a.patientId, 'inpatient_chart', breakGlassReason);
    const [observations, notes, orders, summary] = await Promise.all([
      this.prisma.nursingObservation.findMany({ where: { admissionId }, include: { recordedBy: PERSON }, orderBy: { recordedAt: 'desc' }, take: 200 }),
      this.prisma.nursingNote.findMany({ where: { admissionId }, include: { author: PERSON }, orderBy: { createdAt: 'desc' }, take: 200 }),
      this.prisma.medicationOrder.findMany({ where: { admissionId }, include: { orderedBy: PERSON, stoppedBy: PERSON }, orderBy: { createdAt: 'asc' } }),
      this.prisma.dischargeSummary.findUnique({ where: { admissionId }, include: { author: PERSON, finalizedBy: PERSON } }),
    ]);
    return {
      access: mode,
      observations: observations.map((o) => ({ id: o.id, recordedAt: o.recordedAt.toISOString(), by: o.recordedBy.user.fullName, temperatureC: num(o.temperatureC), pulse: o.pulse, respiratoryRate: o.respiratoryRate, systolic: o.systolic, diastolic: o.diastolic, spo2: o.spo2, painScore: o.painScore, consciousness: o.consciousness, intakeMl: o.intakeMl, outputMl: o.outputMl, note: o.note })),
      notes: notes.map((n) => ({ id: n.id, kind: n.kind, text: n.text, by: n.author.user.fullName, at: (n.writtenAt ?? n.createdAt).toISOString(), syncedLater: Boolean(n.writtenAt) })),
      medicationOrders: orders.map((m) => this.orderView(m)),
      dischargeSummary: summary ? { ...summary, author: summary.author.user.fullName, finalizedBy: summary.finalizedBy?.user.fullName ?? null, finalizedAt: summary.finalizedAt?.toISOString() ?? null, createdAt: summary.createdAt.toISOString(), updatedAt: summary.updatedAt.toISOString() } : null,
    };
  }

  private orderView(m: Prisma.MedicationOrderGetPayload<{ include: { orderedBy: typeof PERSON; stoppedBy: typeof PERSON } }>) {
    return {
      id: m.id, medicineName: m.medicineName, strength: m.strength, dose: m.dose, route: m.route, frequency: m.frequency, scheduleTimes: m.scheduleTimes, asNeeded: m.asNeeded, instructions: m.instructions,
      orderedBy: m.orderedBy.user.fullName, startAt: m.startAt.toISOString(), stoppedAt: m.stoppedAt?.toISOString() ?? null, stoppedBy: m.stoppedBy?.user.fullName ?? null, stopReason: m.stopReason,
    };
  }

  async observe(ctx: ClinicalCtx, admissionId: string, input: ObservationInput) {
    requireAny(ctx, 'nursing.observation.write');
    const a = await this.admission(this.prisma, ctx, admissionId);
    const again = await this.replay(ctx, 'nursingObservation', input.clientId, admissionId, (o: { id: string; recordedAt: Date }) => ({ id: o.id, recordedAt: o.recordedAt.toISOString() }));
    if (again) return again;
    NursingService.active(a);
    const staffId = await this.assertCaring(ctx, a.patientId);
    const at = input.recordedAt ? new Date(input.recordedAt) : new Date();
    if (at.getTime() > Date.now() + 5 * 60_000) throw Errors.badRequest('Observations cannot be recorded in the future', 'TIME_IN_FUTURE');
    if (a.admittedAt && at < a.admittedAt) throw Errors.badRequest('That time is before the admission', 'BEFORE_ADMISSION');
    const { recordedAt: _r, ...values } = input;
    return this.once(ctx, 'nursingObservation', input.clientId, admissionId, (o: { id: string; recordedAt: Date }) => ({ id: o.id, recordedAt: o.recordedAt.toISOString() }), () =>
      this.prisma.$transaction(async (tx) => {
        const o = await tx.nursingObservation.create({ data: { ...values, hospitalId: ctx.scope.hospitalId, admissionId, recordedById: staffId, recordedAt: at } });
        await clinicalEvent(this.audit, tx, ctx, 'nursing.observation.recorded', 'Admission', admissionId, { observationId: o.id, offline: Boolean(input.clientId && input.recordedAt) });
        return { id: o.id, recordedAt: o.recordedAt.toISOString(), replayed: false };
      }),
    );
  }

  /**
   * Offline sync safety: an entry the app sends again (it never heard the answer) returns what was
   * stored the first time instead of a second copy. An id reused on another admission is refused.
   */
  private async replay<T>(ctx: ClinicalCtx, model: 'nursingObservation' | 'nursingNote' | 'medicationAdministration', clientId: string | undefined, admissionId: string, view: (row: never) => T): Promise<(T & { replayed: true }) | null> {
    if (!clientId) return null;
    const row = await (this.prisma[model] as unknown as { findUnique: (a: unknown) => Promise<Record<string, unknown> | null> }).findUnique({ where: { clientId }, ...(model === 'medicationAdministration' ? { include: { order: { select: { admissionId: true } } } } : {}) });
    if (!row) return null;
    const owner = model === 'medicationAdministration' ? (row.order as { admissionId: string }).admissionId : row.admissionId;
    if (owner !== admissionId) throw Errors.conflict('This entry id was already used for another patient', 'CLIENT_ID_REUSED');
    // Only the person who made the entry gets it back; anyone else goes through the normal checks.
    const by = model === 'nursingNote' ? row.authorId : row.recordedById;
    if (by !== requireStaff(ctx)) return null;
    return { ...view(row as never), replayed: true as const };
  }

  /** Runs the create; if a concurrent copy of the same entry won the race, returns that one. */
  private async once<T, V>(ctx: ClinicalCtx, model: 'nursingObservation' | 'nursingNote' | 'medicationAdministration', clientId: string | undefined, admissionId: string, view: (row: never) => V, create: () => Promise<T>): Promise<T | (V & { replayed: true })> {
    try {
      return await create();
    } catch (e) {
      if (clientId && isUnique(e)) {
        const again = await this.replay(ctx, model, clientId, admissionId, view);
        if (again) return again;
      }
      throw e;
    }
  }

  async note(ctx: ClinicalCtx, admissionId: string, input: NursingNoteInput) {
    requireAny(ctx, 'nursing.observation.write', 'consultation.write');
    const a = await this.admission(this.prisma, ctx, admissionId);
    const view = (n: { id: string; createdAt: Date; writtenAt: Date | null }) => ({ id: n.id, at: (n.writtenAt ?? n.createdAt).toISOString() });
    const again = await this.replay(ctx, 'nursingNote', input.clientId, admissionId, view);
    if (again) return again;
    NursingService.active(a);
    const staffId = await this.assertCaring(ctx, a.patientId);
    const writtenAt = input.writtenAt ? new Date(input.writtenAt) : null;
    if (writtenAt && writtenAt.getTime() > Date.now() + 5 * 60_000) throw Errors.badRequest('A note cannot be written in the future', 'TIME_IN_FUTURE');
    if (writtenAt && a.admittedAt && writtenAt < a.admittedAt) throw Errors.badRequest('That time is before the admission', 'BEFORE_ADMISSION');
    return this.once(ctx, 'nursingNote', input.clientId, admissionId, view, () =>
      this.prisma.$transaction(async (tx) => {
        const n = await tx.nursingNote.create({ data: { hospitalId: ctx.scope.hospitalId, admissionId, authorId: staffId, kind: input.kind, text: input.text, writtenAt, clientId: input.clientId ?? null } });
        await clinicalEvent(this.audit, tx, ctx, input.kind === 'HANDOVER' ? 'nursing.handover.recorded' : 'nursing.note.recorded', 'Admission', admissionId, { noteId: n.id, offline: Boolean(writtenAt) });
        return { ...view(n), replayed: false };
      }),
    );
  }

  // ───────────── Medication chart ─────────────

  async orderMedication(ctx: ClinicalCtx, admissionId: string, input: MedicationOrderInput) {
    requireAny(ctx, 'prescription.create');
    const a = await this.admission(this.prisma, ctx, admissionId);
    NursingService.active(a);
    const staffId = await this.assertCaring(ctx, a.patientId);
    return this.prisma.$transaction(async (tx) => {
      const m = await tx.medicationOrder.create({
        data: { hospitalId: ctx.scope.hospitalId, admissionId, orderedById: staffId, medicineName: input.medicineName, strength: input.strength ?? null, dose: input.dose, route: input.route, frequency: input.frequency, scheduleTimes: [...input.scheduleTimes].sort(), asNeeded: input.asNeeded, instructions: input.instructions ?? null },
        include: { orderedBy: PERSON, stoppedBy: PERSON },
      });
      await clinicalEvent(this.audit, tx, ctx, 'medication.ordered', 'MedicationOrder', m.id, { admissionId });
      return this.orderView(m);
    });
  }

  async stopMedication(ctx: ClinicalCtx, admissionId: string, orderId: string, reason: string) {
    requireAny(ctx, 'prescription.create');
    const a = await this.admission(this.prisma, ctx, admissionId);
    const staffId = await this.assertCaring(ctx, a.patientId);
    return this.prisma.$transaction(async (tx) => {
      const m = await tx.medicationOrder.findFirst({ where: { id: orderId, admissionId } });
      if (!m) throw Errors.notFound('Medication order');
      if (m.stoppedAt) throw Errors.conflict('This order is already stopped', 'ORDER_STOPPED');
      const u = await tx.medicationOrder.update({ where: { id: orderId }, data: { stoppedAt: new Date(), stoppedById: staffId, stopReason: reason }, include: { orderedBy: PERSON, stoppedBy: PERSON } });
      await clinicalEvent(this.audit, tx, ctx, 'medication.stopped', 'MedicationOrder', orderId, { admissionId });
      return this.orderView(u);
    });
  }

  /**
   * The medication administration record for one local day: every scheduled dose of every order
   * that was running at that time, with what was recorded (or DUE / OVERDUE), plus as-needed doses.
   */
  async mar(ctx: ClinicalCtx, admissionId: string, date?: string) {
    const a = await this.admission(this.prisma, ctx, admissionId);
    await this.care.assertRead(ctx, a.patientId, 'medication_chart');
    const tz = a.hospital.timezone;
    const day = date ?? localDate(new Date(), tz);
    const start = zonedToUtc(day, 0, tz);
    const end = zonedToUtc(day, 24 * 60, tz);
    const orders = await this.prisma.medicationOrder.findMany({
      where: { admissionId, startAt: { lt: end }, OR: [{ stoppedAt: null }, { stoppedAt: { gt: start } }] },
      include: { administrations: { where: { OR: [{ scheduledFor: { gte: start, lt: end } }, { scheduledFor: null, administeredAt: { gte: start, lt: end } }] }, include: { recordedBy: PERSON } } },
      orderBy: { createdAt: 'asc' },
    });
    const now = Date.now();
    const rows = orders.map((o) => {
      const doses = o.scheduleTimes
        .map((t) => zonedToUtc(day, minuteOf(t), tz))
        .filter((at) => at >= o.startAt && (!o.stoppedAt || at < o.stoppedAt) && (!a.dischargedAt || at < a.dischargedAt))
        .map((at) => {
          const rec = o.administrations.find((r) => r.scheduledFor?.getTime() === at.getTime());
          return {
            scheduledFor: at.toISOString(),
            status: rec ? rec.status : at.getTime() + OVERDUE_AFTER_MIN * 60_000 < now ? 'OVERDUE' : 'DUE',
            administeredAt: rec?.administeredAt?.toISOString() ?? null,
            reason: rec?.reason ?? null,
            recordedBy: rec?.recordedBy.user.fullName ?? null,
          };
        });
      const prn = o.administrations.filter((r) => r.scheduledFor === null).map((r) => ({ administeredAt: r.administeredAt?.toISOString() ?? null, recordedBy: r.recordedBy.user.fullName }));
      return { orderId: o.id, medicine: [o.medicineName, o.strength].filter(Boolean).join(' '), dose: o.dose, route: o.route, frequency: o.frequency, asNeeded: o.asNeeded, instructions: o.instructions, stoppedAt: o.stoppedAt?.toISOString() ?? null, doses, asNeededDoses: prn };
    });
    return { date: day, timezone: tz, orders: rows };
  }

  async administer(ctx: ClinicalCtx, admissionId: string, input: AdministrationInput) {
    requireAny(ctx, 'nursing.medication.administer');
    const a = await this.admission(this.prisma, ctx, admissionId);
    const doseView = (r: { id: string; status: string; scheduledFor: Date | null; administeredAt: Date | null }) => ({ id: r.id, status: r.status, scheduledFor: r.scheduledFor?.toISOString() ?? null, administeredAt: r.administeredAt?.toISOString() ?? null });
    const again = await this.replay(ctx, 'medicationAdministration', input.clientId, admissionId, doseView);
    if (again) return again;
    NursingService.active(a);
    const staffId = await this.assertCaring(ctx, a.patientId);
    const o = await this.prisma.medicationOrder.findFirst({ where: { id: input.orderId, admissionId } });
    if (!o) throw Errors.notFound('Medication order');
    const tz = a.hospital.timezone;
    let scheduledFor: Date | null = null;
    if (o.asNeeded && !o.scheduleTimes.length) {
      if (input.scheduledFor) throw Errors.badRequest('As-needed doses have no scheduled time', 'NOT_A_SCHEDULED_DOSE');
      if (input.status !== 'ADMINISTERED') throw Errors.badRequest('Record as-needed doses only when given', 'INVALID_ADMINISTRATION');
    } else if (input.scheduledFor) {
      scheduledFor = new Date(input.scheduledFor);
      const local = localDate(scheduledFor, tz);
      const valid = o.scheduleTimes.some((t) => zonedToUtc(local, minuteOf(t), tz).getTime() === scheduledFor!.getTime());
      if (!valid || scheduledFor < o.startAt) throw Errors.badRequest('That is not a scheduled dose of this order', 'NOT_A_SCHEDULED_DOSE');
      if (o.stoppedAt && scheduledFor >= o.stoppedAt) throw Errors.conflict('The order was stopped before this dose', 'ORDER_STOPPED');
      if (scheduledFor.getTime() > Date.now() + 2 * 3_600_000) throw Errors.badRequest('Doses more than two hours ahead cannot be recorded yet', 'TIME_IN_FUTURE');
    } else if (!o.asNeeded) {
      throw Errors.badRequest('Choose the scheduled dose being recorded', 'DOSE_REQUIRED');
    } else if (input.status !== 'ADMINISTERED') {
      throw Errors.badRequest('Record as-needed doses only when given', 'INVALID_ADMINISTRATION');
    }
    if (o.stoppedAt && !scheduledFor) throw Errors.conflict('This order is stopped', 'ORDER_STOPPED');
    const administeredAt = input.status === 'ADMINISTERED' ? (input.administeredAt ? new Date(input.administeredAt) : new Date()) : null;
    if (administeredAt && administeredAt.getTime() > Date.now() + 5 * 60_000) throw Errors.badRequest('A dose cannot be recorded as given in the future', 'TIME_IN_FUTURE');
    try {
      return await this.once(ctx, 'medicationAdministration', input.clientId, admissionId, doseView, () =>
        this.prisma.$transaction(async (tx) => {
          const r = await tx.medicationAdministration.create({ data: { hospitalId: ctx.scope.hospitalId, orderId: o.id, scheduledFor, status: input.status, administeredAt, reason: input.reason ?? null, recordedById: staffId, clientId: input.clientId ?? null } });
          await clinicalEvent(this.audit, tx, ctx, `medication.${input.status.toLowerCase()}`, 'MedicationOrder', o.id, { admissionId, administrationId: r.id });
          return { ...doseView(r), replayed: false };
        }),
      );
    } catch (e) {
      // Someone else recorded this dose (e.g. while this app was offline): a clash for a person to see.
      if (isUnique(e)) throw Errors.conflict('This dose has already been recorded', 'DOSE_ALREADY_RECORDED');
      throw e;
    }
  }

  // ───────────── Discharge summary ─────────────

  private async attending(ctx: ClinicalCtx, admissionId: string) {
    requireAny(ctx, 'admission.discharge.approve');
    const staffId = requireStaff(ctx);
    const a = await this.admission(this.prisma, ctx, admissionId);
    if (a.attendingDoctorStaffId !== staffId) throw Errors.forbidden('Only the attending doctor writes the discharge summary', 'NOT_ATTENDING_DOCTOR');
    NursingService.active(a);
    return { a, staffId };
  }

  async saveSummary(ctx: ClinicalCtx, admissionId: string, input: DischargeSummaryInput) {
    const { staffId } = await this.attending(ctx, admissionId);
    return this.prisma.$transaction(async (tx) => {
      const cur = await tx.dischargeSummary.findUnique({ where: { admissionId } });
      if (cur?.status === 'FINAL') throw Errors.conflict('The discharge summary is already signed', 'SUMMARY_FINAL');
      const data = { finalDiagnosis: input.finalDiagnosis, courseInHospital: input.courseInHospital, conditionAtDischarge: input.conditionAtDischarge, dischargeMedications: input.dischargeMedications ?? null, followUpInstructions: input.followUpInstructions ?? null };
      const s = cur ? await tx.dischargeSummary.update({ where: { admissionId }, data }) : await tx.dischargeSummary.create({ data: { ...data, admissionId, hospitalId: ctx.scope.hospitalId, authorId: staffId } });
      await clinicalEvent(this.audit, tx, ctx, 'discharge_summary.saved', 'DischargeSummary', s.id, { admissionId });
      return { id: s.id, status: s.status };
    });
  }

  async finalizeSummary(ctx: ClinicalCtx, admissionId: string, releasedToPatient: boolean) {
    const { staffId } = await this.attending(ctx, admissionId);
    const { patientId } = await this.admission(this.prisma, ctx, admissionId);
    return this.prisma.$transaction(async (tx) => {
      const cur = await tx.dischargeSummary.findUnique({ where: { admissionId } });
      if (!cur) throw Errors.conflict('Write the discharge summary first', 'NO_SUMMARY');
      if (cur.status === 'FINAL') throw Errors.conflict('The discharge summary is already signed', 'SUMMARY_FINAL');
      const s = await tx.dischargeSummary.update({ where: { admissionId }, data: { status: 'FINAL', finalizedAt: new Date(), finalizedById: staffId, releasedToPatient } });
      await clinicalEvent(this.audit, tx, ctx, 'discharge_summary.finalized', 'DischargeSummary', s.id, { admissionId, releasedToPatient },
        releasedToPatient ? { eventType: 'discharge_summary.released', payload: { admissionId, patientId } } : undefined);
      return { id: s.id, status: s.status, finalizedAt: s.finalizedAt!.toISOString(), releasedToPatient };
    });
  }

  /** Releasing a signed summary to the patient later (never withdrawing it). */
  async releaseSummary(ctx: ClinicalCtx, admissionId: string) {
    requireAny(ctx, 'admission.discharge.approve');
    const staffId = requireStaff(ctx);
    const a = await this.admission(this.prisma, ctx, admissionId);
    if (a.attendingDoctorStaffId !== staffId && !has(ctx, 'hospital.settings.manage')) throw Errors.forbidden('Only the attending doctor can release this summary', 'NOT_ATTENDING_DOCTOR');
    return this.prisma.$transaction(async (tx) => {
      const cur = await tx.dischargeSummary.findUnique({ where: { admissionId } });
      if (cur?.status !== 'FINAL') throw Errors.conflict('Only a signed summary can be released', 'SUMMARY_NOT_FINAL');
      await tx.dischargeSummary.update({ where: { admissionId }, data: { releasedToPatient: true } });
      await clinicalEvent(this.audit, tx, ctx, 'discharge_summary.released', 'DischargeSummary', cur.id, { admissionId }, { eventType: 'discharge_summary.released', payload: { admissionId, patientId: a.patientId } });
      return { releasedToPatient: true };
    });
  }
}
