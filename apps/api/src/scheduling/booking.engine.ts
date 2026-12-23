import { pendingTests } from '../clinical/journey';
import { Injectable, Logger, type OnModuleDestroy, type OnModuleInit } from '@nestjs/common';
import { nextReadableId, Prisma, type Appointment, type AppointmentSource } from '@lumio/db';
import { AuditService } from '../audit/audit.service';
import { Errors } from '../common/http/app-exception';
import type { ClientInfo } from '../common/http/request-context';
import { PrismaService } from '../common/prisma/prisma.service';
import { generateSlots, type GeneratedSlot } from './slots';
import { canTransition, releasesSlot, SLOT_OCCUPYING_STATUSES, type AppointmentStatus } from './status';
import { addDays, dateOnly, localDate } from './time';

type Tx = Prisma.TransactionClient;

export const HOLD_MINUTES = 5;
export const MAX_ACTIVE_HOLDS_PER_PATIENT = 2;
export const BOOKING_HORIZON_DAYS = 90;
const WALK_IN_MINUTES = 15;

export interface Actor {
  type: 'USER' | 'PATIENT' | 'SYSTEM' | 'AI_AGENT';
  userId: string | null;
  client?: ClientInfo;
  accessVia?: string | null;
}

export interface SlotView {
  startAt: string;
  endAt: string;
  departmentId: string;
  capacity: number;
  available: number;
  status: 'AVAILABLE' | 'FULL' | 'PAST';
}

/**
 * The one appointment engine used by every channel (portal, reception, phone, walk-in, AI calls).
 * Capacity is protected by conditional UPDATEs on appointment_slots plus a CHECK constraint, so two
 * concurrent requests can never both take the last place.
 */
@Injectable()
export class BookingEngine implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(BookingEngine.name);
  private sweeper?: NodeJS.Timeout;

  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
  ) {}

  onModuleInit() {
    if (process.env.NODE_ENV === 'test') return;
    this.sweeper = setInterval(() => {
      this.releaseExpiredHolds().catch((e: unknown) => this.logger.error(`Hold sweeper failed: ${String(e)}`));
    }, 60_000);
    this.sweeper.unref();
  }

  onModuleDestroy() {
    if (this.sweeper) clearInterval(this.sweeper);
  }

  // ─────────── Doctors and availability ───────────

  async loadDoctor(db: Tx | PrismaService, hospitalId: string, doctorStaffId: string) {
    const doctor = await db.staff.findFirst({
      where: { id: doctorStaffId, hospitalId, status: 'ACTIVE', doctorProfile: { isNot: null }, user: { status: 'ACTIVE' } },
      include: { doctorProfile: true, hospital: { select: { id: true, organizationId: true, timezone: true, status: true } }, user: { select: { fullName: true } } },
    });
    if (!doctor || !doctor.doctorProfile) throw Errors.notFound('Doctor');
    return doctor;
  }

  /** Generated slots for a local date, before capacity is applied. */
  async generatedSlots(db: Tx | PrismaService, hospitalId: string, doctorStaffId: string, date: string, timeZone: string): Promise<GeneratedSlot[]> {
    const [schedules, exceptions] = await Promise.all([
      db.doctorSchedule.findMany({ where: { hospitalId, doctorStaffId, isActive: true } }),
      db.doctorAvailabilityException.findMany({ where: { hospitalId, doctorStaffId, date: dateOnly(date) } }),
    ]);
    return generateSlots(date, timeZone, schedules, exceptions);
  }

  async availability(hospitalId: string, doctorStaffId: string, date: string): Promise<{ date: string; timeZone: string; acceptingAppointments: boolean; slots: SlotView[] }> {
    const doctor = await this.loadDoctor(this.prisma, hospitalId, doctorStaffId);
    const tz = doctor.hospital.timezone;
    const today = localDate(new Date(), tz);
    if (date > addDays(today, BOOKING_HORIZON_DAYS)) throw Errors.badRequest(`Appointments can be booked up to ${BOOKING_HORIZON_DAYS} days ahead`, 'OUTSIDE_BOOKING_WINDOW');
    const generated = await this.generatedSlots(this.prisma, hospitalId, doctorStaffId, date, tz);
    if (generated.length) await this.releaseExpiredHolds();
    const rows = generated.length
      ? await this.prisma.appointmentSlot.findMany({ where: { doctorStaffId, startAt: { in: generated.map((g) => g.startAt) } } })
      : [];
    const byStart = new Map(rows.map((r) => [r.startAt.getTime(), r]));
    const now = Date.now();
    const accepting = doctor.doctorProfile!.isAcceptingAppointments && doctor.hospital.status === 'ACTIVE';
    return {
      date,
      timeZone: tz,
      acceptingAppointments: accepting,
      slots: generated.map((g) => {
        const row = byStart.get(g.startAt.getTime());
        const capacity = row?.capacity ?? g.capacity;
        const available = Math.max(0, capacity - (row?.bookedCount ?? 0) - (row?.heldCount ?? 0));
        const past = g.startAt.getTime() <= now;
        return {
          startAt: g.startAt.toISOString(),
          endAt: g.endAt.toISOString(),
          departmentId: g.departmentId,
          capacity,
          available: past || !accepting ? 0 : available,
          status: past ? 'PAST' : available > 0 && accepting ? 'AVAILABLE' : 'FULL',
        };
      }),
    };
  }

  // ─────────── Slot counters ───────────

  /** Finds the generated slot at startAt and materializes its row. Rejects times that are not a slot. */
  private async resolveSlot(tx: Tx, hospitalId: string, doctorStaffId: string, startAt: Date, timeZone: string) {
    const date = localDate(startAt, timeZone);
    const today = localDate(new Date(), timeZone);
    if (startAt.getTime() <= Date.now()) throw Errors.badRequest('That time has already passed', 'SLOT_IN_PAST');
    if (date > addDays(today, BOOKING_HORIZON_DAYS)) throw Errors.badRequest(`Appointments can be booked up to ${BOOKING_HORIZON_DAYS} days ahead`, 'OUTSIDE_BOOKING_WINDOW');
    const generated = (await this.generatedSlots(tx, hospitalId, doctorStaffId, date, timeZone)).find((g) => g.startAt.getTime() === startAt.getTime());
    if (!generated) throw Errors.badRequest('The doctor has no slot at that time', 'SLOT_NOT_AVAILABLE');
    await tx.$executeRaw`
      INSERT INTO appointment_slots (id, "hospitalId", "doctorStaffId", "departmentId", "startAt", "endAt", capacity, "updatedAt")
      VALUES (gen_random_uuid(), ${hospitalId}::uuid, ${doctorStaffId}::uuid, ${generated.departmentId}::uuid, ${generated.startAt}, ${generated.endAt}, ${generated.capacity}, now())
      ON CONFLICT ("doctorStaffId", "startAt") DO NOTHING`;
    const slot = await tx.appointmentSlot.findUniqueOrThrow({ where: { doctorStaffId_startAt: { doctorStaffId, startAt: generated.startAt } } });
    await this.releaseExpiredHolds(tx, [slot.id]);
    return slot;
  }

  private async takePlace(tx: Tx, slotId: string, kind: 'booked' | 'held') {
    const n =
      kind === 'booked'
        ? await tx.$executeRaw`UPDATE appointment_slots SET "bookedCount" = "bookedCount" + 1, "updatedAt" = now() WHERE id = ${slotId}::uuid AND "bookedCount" + "heldCount" < capacity`
        : await tx.$executeRaw`UPDATE appointment_slots SET "heldCount" = "heldCount" + 1, "updatedAt" = now() WHERE id = ${slotId}::uuid AND "bookedCount" + "heldCount" < capacity`;
    if (n !== 1) throw Errors.conflict('This slot was just taken. Please choose another time.', 'SLOT_FULL');
  }

  private async releasePlace(tx: Tx, slotId: string, kind: 'booked' | 'held') {
    if (kind === 'booked') await tx.$executeRaw`UPDATE appointment_slots SET "bookedCount" = "bookedCount" - 1, "updatedAt" = now() WHERE id = ${slotId}::uuid AND "bookedCount" > 0`;
    else await tx.$executeRaw`UPDATE appointment_slots SET "heldCount" = "heldCount" - 1, "updatedAt" = now() WHERE id = ${slotId}::uuid AND "heldCount" > 0`;
  }

  /** Expires ACTIVE holds past their time and returns their places. Safe to run concurrently. */
  async releaseExpiredHolds(tx?: Tx, slotIds?: string[]): Promise<number> {
    const db = tx ?? this.prisma;
    const filter = slotIds?.length ? Prisma.sql`AND "slotId" = ANY(${slotIds}::uuid[])` : Prisma.empty;
    const rows = await db.$queryRaw<{ n: number }[]>`
      WITH expired AS (
        UPDATE appointment_slot_holds SET status = 'EXPIRED', "updatedAt" = now()
        WHERE status = 'ACTIVE' AND "expiresAt" <= now() ${filter}
        RETURNING "slotId"
      ), counts AS (SELECT "slotId", count(*)::int AS n FROM expired GROUP BY "slotId"),
      upd AS (
        UPDATE appointment_slots s SET "heldCount" = GREATEST(s."heldCount" - c.n, 0), "updatedAt" = now()
        FROM counts c WHERE s.id = c."slotId" RETURNING c.n
      )
      SELECT COALESCE(sum(n), 0)::int AS n FROM upd`;
    return rows[0]?.n ?? 0;
  }

  // ─────────── Holds (online booking) ───────────

  async hold(input: { hospitalId: string; doctorStaffId: string; patientId: string; startAt: Date; actor: Actor; rescheduleOf?: string }) {
    return this.prisma.$transaction(async (tx) => {
      const doctor = await this.loadDoctor(tx, input.hospitalId, input.doctorStaffId);
      this.assertBookable(doctor);
      await this.assertPatientActive(tx, input.patientId);
      const active = await tx.appointmentSlotHold.count({ where: { patientId: input.patientId, status: 'ACTIVE', expiresAt: { gt: new Date() } } });
      if (active >= MAX_ACTIVE_HOLDS_PER_PATIENT) throw Errors.conflict('Finish or cancel your current booking first', 'TOO_MANY_HOLDS');
      const slot = await this.resolveSlot(tx, input.hospitalId, input.doctorStaffId, input.startAt, doctor.hospital.timezone);
      await this.assertNoDuplicateBooking(tx, input.patientId, input.doctorStaffId, input.startAt, doctor.hospital.timezone, input.rescheduleOf);
      const existing = await tx.appointmentSlotHold.findFirst({ where: { slotId: slot.id, patientId: input.patientId, status: 'ACTIVE' } });
      if (existing) return existing;
      await this.takePlace(tx, slot.id, 'held');
      return tx.appointmentSlotHold.create({
        data: { slotId: slot.id, patientId: input.patientId, createdById: input.actor.userId, expiresAt: new Date(Date.now() + HOLD_MINUTES * 60_000) },
      });
    });
  }

  async releaseHold(holdId: string, patientId: string) {
    return this.prisma.$transaction(async (tx) => {
      const n = await tx.appointmentSlotHold.updateMany({ where: { id: holdId, patientId, status: 'ACTIVE' }, data: { status: 'RELEASED' } });
      if (n.count === 0) throw Errors.notFound('Active hold');
      const hold = await tx.appointmentSlotHold.findUniqueOrThrow({ where: { id: holdId } });
      await this.releasePlace(tx, hold.slotId, 'held');
    });
  }

  // ─────────── Booking ───────────

  async book(input: {
    hospitalId: string;
    organizationId: string;
    doctorStaffId: string;
    patientId: string;
    startAt?: Date;
    departmentId?: string;
    source: AppointmentSource;
    reason?: string;
    holdId?: string;
    checkInNow?: boolean;
    actor: Actor;
  }): Promise<Appointment> {
    return this.prisma.$transaction((tx) => this.bookInTx(tx, input));
  }

  async bookInTx(
    tx: Tx,
    input: Parameters<BookingEngine['book']>[0] & { rescheduledFromId?: string },
  ): Promise<Appointment> {
    const doctor = await this.loadDoctor(tx, input.hospitalId, input.doctorStaffId);
    this.assertBookable(doctor);
    await this.assertPatientActive(tx, input.patientId);
    const tz = doctor.hospital.timezone;

    let slotId: string | null = null;
    let startAt: Date;
    let endAt: Date;
    let departmentId: string;

    if (input.source === 'WALK_IN' && !input.startAt) {
      // Walk-in queue: no scheduled slot. The doctor must work in the department today.
      departmentId = input.departmentId!;
      const inDept = await tx.staffDepartment.findFirst({ where: { staffId: doctor.id, departmentId, department: { hospitalId: input.hospitalId, isActive: true } } });
      if (!inDept) throw Errors.badRequest('The doctor does not work in that department', 'DOCTOR_NOT_IN_DEPARTMENT');
      startAt = new Date();
      endAt = new Date(startAt.getTime() + WALK_IN_MINUTES * 60_000);
      await this.assertNoDuplicateBooking(tx, input.patientId, doctor.id, startAt, tz);
    } else {
      if (!input.startAt) throw Errors.badRequest('Choose a slot', 'VALIDATION_FAILED');
      const slot = await this.resolveSlot(tx, input.hospitalId, doctor.id, input.startAt, tz);
      if (input.holdId) {
        const holds = await tx.$queryRaw<{ id: string }[]>`SELECT id FROM appointment_slot_holds WHERE id = ${input.holdId}::uuid FOR UPDATE`;
        const hold = holds.length ? await tx.appointmentSlotHold.findUnique({ where: { id: input.holdId } }) : null;
        if (!hold || hold.patientId !== input.patientId || hold.slotId !== slot.id) throw Errors.notFound('Hold');
        if (hold.status !== 'ACTIVE' || hold.expiresAt.getTime() <= Date.now()) throw Errors.conflict('Your hold on this slot has expired. Please choose the time again.', 'HOLD_EXPIRED');
      }
      await this.assertNoDuplicateBooking(tx, input.patientId, doctor.id, slot.startAt, tz, input.rescheduledFromId);
      if (input.holdId) {
        const hold = await tx.appointmentSlotHold.findUniqueOrThrow({ where: { id: input.holdId } });
        await tx.appointmentSlotHold.update({ where: { id: hold.id }, data: { status: 'CONSUMED' } });
        const moved = await tx.$executeRaw`UPDATE appointment_slots SET "heldCount" = "heldCount" - 1, "bookedCount" = "bookedCount" + 1, "updatedAt" = now() WHERE id = ${slot.id}::uuid AND "heldCount" > 0`;
        if (moved !== 1) throw Errors.conflict('Your hold on this slot has expired. Please choose the time again.', 'HOLD_EXPIRED');
      } else {
        await this.takePlace(tx, slot.id, 'booked');
      }
      slotId = slot.id;
      startAt = slot.startAt;
      endAt = slot.endAt;
      departmentId = slot.departmentId;
    }

    const appointment = await tx.appointment.create({
      data: {
        appointmentNumber: await nextReadableId(tx, 'APPOINTMENT'),
        hospitalId: input.hospitalId,
        departmentId,
        doctorStaffId: doctor.id,
        patientId: input.patientId,
        slotId,
        startAt,
        endAt,
        source: input.source,
        status: 'CONFIRMED',
        reason: input.reason ?? null,
        bookedById: input.actor.userId,
        rescheduledFromId: input.rescheduledFromId ?? null,
      },
    });
    await tx.appointmentStatusHistory.create({
      data: { appointmentId: appointment.id, fromStatus: null, toStatus: 'CONFIRMED', changedById: input.actor.userId, actorType: input.actor.type, reason: `Booked via ${input.source}` },
    });
    await this.recordEvent(tx, 'appointment.created', appointment, input.organizationId, input.actor, { source: input.source });

    if (input.checkInNow || (input.source === 'WALK_IN' && !input.startAt)) {
      return (await this.checkInInTx(tx, appointment.id, input.hospitalId, input.organizationId, input.actor)).appointment;
    }
    return appointment;
  }

  // ─────────── Status changes ───────────

  private async lockAppointment(tx: Tx, id: string, hospitalId: string) {
    await tx.$queryRaw`SELECT id FROM appointments WHERE id = ${id}::uuid FOR UPDATE`;
    const a = await tx.appointment.findFirst({ where: { id, hospitalId } });
    if (!a) throw Errors.notFound('Appointment');
    return a;
  }

  private async transition(tx: Tx, a: Appointment, to: AppointmentStatus, actor: Actor, reason?: string, extra: Prisma.AppointmentUpdateInput = {}) {
    if (!canTransition(a.status, to)) {
      throw Errors.conflict(`A ${a.status.toLowerCase().replace('_', ' ')} appointment cannot be marked ${to.toLowerCase().replace('_', ' ')}`, 'INVALID_STATUS_TRANSITION');
    }
    if (a.slotId && releasesSlot(a.status, to)) await this.releasePlace(tx, a.slotId, 'booked');
    const updated = await tx.appointment.update({ where: { id: a.id }, data: { status: to, ...extra } });
    await tx.appointmentStatusHistory.create({ data: { appointmentId: a.id, fromStatus: a.status, toStatus: to, changedById: actor.userId, actorType: actor.type, reason: reason ?? null } });
    return updated;
  }

  async cancel(id: string, hospitalId: string, organizationId: string, reason: string, actor: Actor, opts: { patientId?: string } = {}) {
    return this.prisma.$transaction(async (tx) => {
      const a = await this.lockAppointment(tx, id, hospitalId);
      if (opts.patientId && a.patientId !== opts.patientId) throw Errors.notFound('Appointment');
      if (opts.patientId && a.startAt.getTime() <= Date.now()) throw Errors.conflict('Past appointments cannot be cancelled online. Please contact the hospital.', 'TOO_LATE_TO_CANCEL');
      const updated = await this.transition(tx, a, 'CANCELLED', actor, reason, { cancelledAt: new Date(), cancelReason: reason });
      // A follow-up booked into this appointment goes back to "planned" so it can be booked again.
      await tx.followUp.updateMany({ where: { appointmentId: id, status: 'BOOKED' }, data: { status: 'PLANNED', appointmentId: null } });
      await this.recordEvent(tx, 'appointment.cancelled', updated, organizationId, actor);
      return updated;
    });
  }

  async reschedule(id: string, hospitalId: string, organizationId: string, newStartAt: Date, actor: Actor, opts: { patientId?: string; holdId?: string; reason?: string } = {}) {
    return this.prisma.$transaction(async (tx) => {
      const old = await this.lockAppointment(tx, id, hospitalId);
      if (opts.patientId && old.patientId !== opts.patientId) throw Errors.notFound('Appointment');
      if (!canTransition(old.status, 'RESCHEDULED')) throw Errors.conflict('Only upcoming appointments can be rescheduled', 'INVALID_STATUS_TRANSITION');
      if (newStartAt.getTime() === old.startAt.getTime()) throw Errors.badRequest('Choose a different time', 'SAME_SLOT');
      // Free the old place first so a doctor with one slot left can still move the patient within the day.
      await this.transition(tx, old, 'RESCHEDULED', actor, opts.reason ?? 'Rescheduled');
      const created = await this.bookInTx(tx, {
        hospitalId,
        organizationId,
        doctorStaffId: old.doctorStaffId,
        patientId: old.patientId,
        startAt: newStartAt,
        source: old.source,
        reason: old.reason ?? undefined,
        holdId: opts.holdId,
        actor,
        rescheduledFromId: old.id,
      });
      // Keep a booked follow-up pointing at the live appointment.
      await tx.followUp.updateMany({ where: { appointmentId: old.id, status: 'BOOKED' }, data: { appointmentId: created.id } });
      await this.recordEvent(tx, 'appointment.rescheduled', created, organizationId, actor, { previousAppointmentId: old.id });
      return created;
    });
  }

  async checkIn(id: string, hospitalId: string, organizationId: string, actor: Actor) {
    return this.prisma.$transaction((tx) => this.checkInInTx(tx, id, hospitalId, organizationId, actor));
  }

  private async checkInInTx(tx: Tx, id: string, hospitalId: string, organizationId: string, actor: Actor) {
    const a = await this.lockAppointment(tx, id, hospitalId);
    const hospital = await tx.hospital.findUniqueOrThrow({ where: { id: hospitalId }, select: { timezone: true } });
    const today = localDate(new Date(), hospital.timezone);
    if (localDate(a.startAt, hospital.timezone) !== today) throw Errors.conflict('Patients can only be checked in on the day of their appointment', 'NOT_APPOINTMENT_DAY');
    const updated = await this.transition(tx, a, 'CHECKED_IN', actor, 'Checked in', { checkedInAt: new Date() });

    // Token numbers are per doctor per day. The advisory lock serializes concurrent check-ins.
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`${hospitalId}:${a.doctorStaffId}:${today}`}))`;
    const last = await tx.visit.aggregate({ where: { hospitalId, doctorStaffId: a.doctorStaffId, queueDate: dateOnly(today), type: 'OPD' }, _max: { tokenNumber: true } });
    const visit = await tx.visit.create({
      data: {
        visitNumber: await nextReadableId(tx, 'VISIT'),
        hospitalId,
        patientId: a.patientId,
        departmentId: a.departmentId,
        doctorStaffId: a.doctorStaffId,
        appointmentId: a.id,
        queueDate: dateOnly(today),
        tokenNumber: (last._max.tokenNumber ?? 0) + 1,
        checkedInById: actor.userId,
      },
    });
    await this.recordEvent(tx, 'patient.checked_in', updated, organizationId, actor, { visitId: visit.id, tokenNumber: visit.tokenNumber });
    await tx.transactionalOutbox.create({ data: { eventType: 'visit.created', aggregateType: 'Visit', aggregateId: visit.id, hospitalId, payload: { visitId: visit.id, appointmentId: a.id, tokenNumber: visit.tokenNumber } } });
    return { appointment: updated, visit };
  }

  async changeStatus(id: string, hospitalId: string, organizationId: string, to: 'IN_CONSULTATION' | 'COMPLETED' | 'NO_SHOW', actor: Actor, reason?: string) {
    return this.prisma.$transaction(async (tx) => {
      if (to === 'COMPLETED') await this.assertCanCloseFromQueue(tx, id, hospitalId);
      return this.changeStatusInTx(tx, id, hospitalId, organizationId, to, actor, reason);
    });
  }

  /** Closing from the queue would lock the doctor out of a visit that is still going on. */
  private async assertCanCloseFromQueue(tx: Tx, appointmentId: string, hospitalId: string) {
    const visit = await tx.visit.findFirst({ where: { appointmentId, hospitalId, status: 'OPEN' }, select: { id: true, consultation: { select: { status: true } } } });
    if (!visit) return;
    if (visit.consultation?.status === 'DRAFT') throw Errors.conflict('The doctor has not finished this consultation. It closes when the doctor finalizes it.', 'CONSULTATION_OPEN');
    if (await pendingTests(tx, visit.id)) throw Errors.conflict('Tests or scans are still pending for this visit', 'TESTS_PENDING');
  }

  /** Same as changeStatus, inside the caller's transaction (used by consultations). */
  async changeStatusInTx(tx: Tx, id: string, hospitalId: string, organizationId: string, to: 'IN_CONSULTATION' | 'COMPLETED' | 'NO_SHOW', actor: Actor, reason?: string) {
    {
      const a = await this.lockAppointment(tx, id, hospitalId);
      if (to === 'NO_SHOW' && a.startAt.getTime() > Date.now()) throw Errors.conflict('A patient can only be marked as no-show after the appointment time', 'TOO_EARLY_FOR_NO_SHOW');
      const updated = await this.transition(tx, a, to, actor, reason);
      if (to === 'COMPLETED') await tx.visit.updateMany({ where: { appointmentId: a.id, status: 'OPEN' }, data: { status: 'COMPLETED', completedAt: new Date() } });
      if (to === 'NO_SHOW') await tx.visit.updateMany({ where: { appointmentId: a.id, status: 'OPEN' }, data: { status: 'CANCELLED' } });
      const event = to === 'IN_CONSULTATION' ? 'consultation.started' : to === 'COMPLETED' ? 'consultation.completed' : 'appointment.no_show';
      await this.recordEvent(tx, event, updated, organizationId, actor);
      return updated;
    }
  }

  // ─────────── Guards and events ───────────

  private assertBookable(doctor: Awaited<ReturnType<BookingEngine['loadDoctor']>>) {
    if (doctor.hospital.status !== 'ACTIVE') throw Errors.conflict('This hospital is not accepting appointments right now', 'HOSPITAL_INACTIVE');
    if (!doctor.doctorProfile!.isAcceptingAppointments) throw Errors.conflict('This doctor is not accepting appointments right now', 'DOCTOR_NOT_ACCEPTING');
  }

  private async assertPatientActive(tx: Tx, patientId: string) {
    const p = await tx.patient.findUnique({ where: { id: patientId }, select: { status: true, mergedIntoId: true } });
    if (!p) throw Errors.notFound('Patient');
    if (p.status === 'MERGED') throw Errors.conflict('This patient record was merged into another record. Use the surviving record.', 'PATIENT_MERGED');
    if (p.status !== 'ACTIVE') throw Errors.conflict('This patient record is not active', 'PATIENT_INACTIVE');
  }

  /** One active appointment per patient per doctor per local day. */
  private async assertNoDuplicateBooking(tx: Tx, patientId: string, doctorStaffId: string, startAt: Date, tz: string, ignoreId?: string) {
    const day = localDate(startAt, tz);
    const existing = await tx.appointment.findMany({
      where: {
        patientId,
        doctorStaffId,
        status: { in: ['PENDING', 'CONFIRMED', 'CHECKED_IN', 'IN_CONSULTATION'] },
        startAt: { gte: new Date(startAt.getTime() - 36 * 3600_000), lte: new Date(startAt.getTime() + 36 * 3600_000) },
        ...(ignoreId ? { id: { not: ignoreId } } : {}),
      },
      select: { id: true, startAt: true, appointmentNumber: true },
    });
    const clash = existing.find((e) => localDate(e.startAt, tz) === day);
    if (clash) throw Errors.conflict(`The patient already has appointment ${clash.appointmentNumber} with this doctor that day`, 'DUPLICATE_BOOKING');
  }

  private async recordEvent(tx: Tx, action: string, a: Appointment, organizationId: string, actor: Actor, metadata: Record<string, string | number> = {}) {
    await this.audit.record(
      {
        actorType: actor.type,
        actorUserId: actor.userId,
        action,
        entityType: 'Appointment',
        entityId: a.id,
        hospitalId: a.hospitalId,
        organizationId,
        accessVia: actor.accessVia ?? null,
        requestId: actor.client?.requestId ?? null,
        ipAddress: actor.client?.ipAddress ?? null,
        userAgent: actor.client?.userAgent ?? null,
        metadata: { appointmentNumber: a.appointmentNumber, status: a.status, ...metadata },
      },
      tx,
    );
    await tx.transactionalOutbox.create({
      data: { eventType: action, aggregateType: 'Appointment', aggregateId: a.id, hospitalId: a.hospitalId, payload: { appointmentId: a.id, status: a.status, ...metadata } },
    });
  }
}

export { SLOT_OCCUPYING_STATUSES };
