import { HttpException, Injectable } from '@nestjs/common';
import { Prisma } from '@lumio/db';
import { nextReadableId } from '@lumio/db';
import { maskPhone, normalizePhone } from '@lumio/shared-utils';
import { voiceToolSchemas, type VoiceToolName } from '@lumio/validation';
import { AuditService } from '../audit/audit.service';
import { APP_CONFIG, type AppConfig } from '../common/config/env';
import { AppException, Errors } from '../common/http/app-exception';
import { PrismaService } from '../common/prisma/prisma.service';
import { StaffPatientsService } from '../patients/staff-patients.service';
import { BookingEngine, type Actor } from '../scheduling/booking.engine';
import { Inject } from '@nestjs/common';

const AI: Actor = { type: 'AI_AGENT', userId: null, accessVia: 'voice_agent' };

export interface ToolResult {
  ok: boolean;
  /** What happened, for the agent to phrase. On !ok, `code` says why and `say` is a safe line to use. */
  data?: unknown;
  code?: string;
  say?: string;
  /** The agent should hand the call to a person. */
  transfer?: boolean;
}

interface CallRow {
  id: string;
  hospitalId: string;
  language: string;
  patientId: string | null;
  status: string;
}

/**
 * The AI receptionist's only way into the HMS. Every call to a tool is validated, scoped to the call's
 * hospital and identified patient, executed through the same services the website and reception use,
 * and logged (inputs masked). A booking is reported as done only when the booking engine committed it.
 */
@Injectable()
export class VoiceToolsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly engine: BookingEngine,
    private readonly patients: StaffPatientsService,
    private readonly audit: AuditService,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
  ) {}

  async execute(callId: string, tool: string, rawInput: unknown): Promise<ToolResult> {
    const started = Date.now();
    const call = await this.prisma.voiceCall.findUnique({ where: { id: callId }, select: { id: true, hospitalId: true, language: true, patientId: true, status: true } });
    if (!call) throw Errors.notFound('Call');
    if (call.status !== 'IN_PROGRESS') throw Errors.conflict('This call has ended', 'CALL_NOT_ACTIVE');
    if (!(tool in voiceToolSchemas)) throw Errors.badRequest(`Unknown tool ${tool}`, 'UNKNOWN_TOOL');
    const name = tool as VoiceToolName;
    const parsed = voiceToolSchemas[name].safeParse(rawInput ?? {});
    let result: ToolResult;
    let status: 'SUCCEEDED' | 'REJECTED' | 'FAILED';
    if (!parsed.success) {
      result = { ok: false, code: 'VALIDATION_FAILED', data: { issues: parsed.error.issues.map((i) => ({ path: i.path.join('.'), message: i.message })) } };
      status = 'REJECTED';
    } else {
      try {
        result = await this.run(call, name, parsed.data as never);
        status = result.ok ? 'SUCCEEDED' : 'REJECTED';
      } catch (e) {
        if (e instanceof HttpException) {
          const body = e.getResponse() as { code?: string; message?: string };
          result = { ok: false, code: (e as AppException).code ?? body.code ?? 'REJECTED', say: typeof body.message === 'string' ? body.message : undefined };
          status = 'REJECTED';
        } else {
          result = { ok: false, code: 'TOOL_ERROR', say: 'Sorry, I could not do that. Let me connect you to the reception.', transfer: true };
          status = 'FAILED';
        }
      }
    }
    await this.prisma.voiceAgentToolExecution.create({
      data: { callId, tool, input: mask(rawInput) as Prisma.InputJsonValue, output: (result.data ?? null) as Prisma.InputJsonValue, status, errorCode: result.ok ? null : (result.code ?? null), durationMs: Date.now() - started },
    });
    return result;
  }

  private async run(call: CallRow, tool: VoiceToolName, input: Record<string, unknown>): Promise<ToolResult> {
    const hospitalId = call.hospitalId;
    switch (tool) {
      case 'get_hospital_info': {
        const h = await this.prisma.hospital.findUniqueOrThrow({ where: { id: hospitalId }, select: { name: true, phone: true, addressLine1: true, city: true, timezone: true, voiceConfig: { select: { workingHours: true, emergencyNumber: true } } } });
        return { ok: true, data: { name: h.name, phone: h.phone, address: [h.addressLine1, h.city].filter(Boolean).join(', '), timezone: h.timezone, workingHours: h.voiceConfig?.workingHours ?? [], emergencyNumber: h.voiceConfig?.emergencyNumber ?? '112' } };
      }
      case 'search_departments': {
        const q = input.query as string | undefined;
        const rows = await this.prisma.department.findMany({ where: { hospitalId, isActive: true, ...(q ? { name: { contains: q, mode: 'insensitive' } } : {}) }, select: { id: true, name: true }, orderBy: { name: 'asc' }, take: 20 });
        return { ok: true, data: { departments: rows } };
      }
      case 'search_doctors': {
        const q = input.query as string | undefined;
        const rows = await this.prisma.staff.findMany({
          where: {
            hospitalId,
            status: 'ACTIVE',
            doctorProfile: { is: { isAcceptingAppointments: true } },
            ...(input.departmentId ? { departments: { some: { departmentId: input.departmentId as string } } } : {}),
            ...(q ? { OR: [{ user: { fullName: { contains: q, mode: 'insensitive' } } }, { doctorProfile: { is: { specialization: { contains: q, mode: 'insensitive' } } } }] } : {}),
          },
          select: { id: true, user: { select: { fullName: true } }, doctorProfile: { select: { specialization: true } }, departments: { select: { department: { select: { id: true, name: true } } } } },
          take: 20,
        });
        return { ok: true, data: { doctors: rows.map((d) => ({ doctorStaffId: d.id, name: d.user.fullName, specialization: d.doctorProfile?.specialization ?? null, departments: d.departments.map((x) => x.department) })) } };
      }
      case 'get_available_slots': {
        const a = await this.engine.availability(hospitalId, input.doctorStaffId as string, input.date as string);
        if (!a.acceptingAppointments) return { ok: true, data: { available: false, reason: 'The doctor is not taking appointments' } };
        const free = a.slots.filter((s) => s.status === 'AVAILABLE').slice(0, 12);
        const fmt = new Intl.DateTimeFormat('en-IN', { hour: 'numeric', minute: '2-digit', hour12: true, timeZone: a.timeZone });
        return { ok: true, data: { date: a.date, available: free.length > 0, slots: free.map((s) => ({ startAt: s.startAt, label: fmt.format(new Date(s.startAt)) })) } };
      }
      case 'find_patient': {
        const phone = normalizePhone(input.phone as string);
        if (!phone) return { ok: false, code: 'INVALID_PHONE' };
        const rows = await this.prisma.patient.findMany({
          where: { status: 'ACTIVE', dateOfBirth: new Date(`${input.dateOfBirth as string}T00:00:00Z`), contacts: { some: { type: 'PHONE', normalizedValue: phone } } },
          select: { id: true, fullName: true },
          take: 3,
        });
        if (rows.length > 1) return { ok: false, code: 'AMBIGUOUS_PATIENT', transfer: true, say: 'I found more than one record. Let me connect you to the reception to help.' };
        if (rows.length === 0) return { ok: true, data: { found: false } };
        await this.prisma.voiceCall.update({ where: { id: call.id }, data: { patientId: rows[0]!.id } });
        return { ok: true, data: { found: true, patientId: rows[0]!.id, firstName: rows[0]!.fullName.split(/\s+/)[0] } };
      }
      case 'register_patient': {
        if (call.patientId) return { ok: false, code: 'ALREADY_IDENTIFIED', say: 'You are already identified on this call.' };
        const phone = normalizePhone(input.phone as string);
        if (!phone) return { ok: false, code: 'INVALID_PHONE' };
        const dups = await this.patients.findDuplicates({ fullName: input.fullName as string, dateOfBirth: input.dateOfBirth as string, phone: input.phone as string });
        // Never guess between people: a possible match goes to a person, who can check identity.
        if (dups.length) return { ok: false, code: 'POSSIBLE_DUPLICATE', transfer: true, say: 'You may already be registered with us. Let me connect you to the reception to check.' };
        const patient = await this.prisma.$transaction(async (tx) => {
          const p = await tx.patient.create({
            data: {
              globalPatientId: await nextReadableId(tx, 'PATIENT'),
              fullName: input.fullName as string,
              dateOfBirth: new Date(`${input.dateOfBirth as string}T00:00:00Z`),
              gender: (input.gender as 'FEMALE' | undefined) ?? null,
              registrationSource: 'AI_CALL',
              registeredAtHospitalId: hospitalId,
              preferredLanguage: call.language,
              contacts: { create: [{ type: 'PHONE', value: input.phone as string, normalizedValue: phone, isPrimary: true }] },
              consents: { create: { type: 'REGISTRATION_TERMS', status: 'GRANTED', version: this.config.CONSENT_TERMS_VERSION, source: 'AI_CALL', hospitalId } },
            },
            select: { id: true, globalPatientId: true, fullName: true },
          });
          await tx.voiceCall.update({ where: { id: call.id }, data: { patientId: p.id } });
          await this.audit.record({ actorType: 'AI_AGENT', action: 'patient.registered', entityType: 'Patient', entityId: p.id, hospitalId, metadata: { source: 'AI_CALL', callId: call.id } }, tx);
          return p;
        });
        return { ok: true, data: { registered: true, patientId: patient.id, globalPatientId: patient.globalPatientId, firstName: patient.fullName.split(/\s+/)[0] } };
      }
      case 'create_appointment': {
        this.assertCaller(call, input.patientId as string);
        const h = await this.prisma.hospital.findUniqueOrThrow({ where: { id: hospitalId }, select: { organizationId: true, timezone: true } });
        const a = await this.engine.book({ hospitalId, organizationId: h.organizationId, doctorStaffId: input.doctorStaffId as string, patientId: input.patientId as string, startAt: new Date(input.startAt as string), source: 'AI_CALL', reason: input.reason as string | undefined, actor: AI });
        await this.prisma.voiceCall.update({ where: { id: call.id }, data: { appointmentId: a.id } });
        return { ok: true, data: { booked: true, appointmentId: a.id, appointmentNumber: a.appointmentNumber, startAt: a.startAt.toISOString(), label: label(a.startAt, h.timezone) } };
      }
      case 'check_appointments': {
        this.assertCaller(call, input.patientId as string);
        const tz = (await this.prisma.hospital.findUniqueOrThrow({ where: { id: hospitalId }, select: { timezone: true } })).timezone;
        const rows = await this.prisma.appointment.findMany({
          where: { hospitalId, patientId: input.patientId as string, status: { in: ['PENDING', 'CONFIRMED'] }, startAt: { gte: new Date() } },
          select: { id: true, appointmentNumber: true, startAt: true, doctor: { select: { user: { select: { fullName: true } } } } },
          orderBy: { startAt: 'asc' },
          take: 10,
        });
        return { ok: true, data: { appointments: rows.map((r) => ({ appointmentId: r.id, appointmentNumber: r.appointmentNumber, startAt: r.startAt.toISOString(), label: label(r.startAt, tz), doctor: r.doctor.user.fullName })) } };
      }
      case 'reschedule_appointment': {
        this.assertCaller(call, input.patientId as string);
        const h = await this.prisma.hospital.findUniqueOrThrow({ where: { id: hospitalId }, select: { organizationId: true, timezone: true } });
        const a = await this.engine.reschedule(input.appointmentId as string, hospitalId, h.organizationId, new Date(input.startAt as string), AI, { patientId: input.patientId as string, reason: 'Rescheduled by the caller through the AI receptionist' });
        await this.prisma.voiceCall.update({ where: { id: call.id }, data: { appointmentId: a.id } });
        return { ok: true, data: { rescheduled: true, appointmentId: a.id, appointmentNumber: a.appointmentNumber, startAt: a.startAt.toISOString(), label: label(a.startAt, h.timezone) } };
      }
      case 'cancel_appointment': {
        this.assertCaller(call, input.patientId as string);
        const h = await this.prisma.hospital.findUniqueOrThrow({ where: { id: hospitalId }, select: { organizationId: true } });
        const a = await this.engine.cancel(input.appointmentId as string, hospitalId, h.organizationId, 'Cancelled by the caller through the AI receptionist', AI, { patientId: input.patientId as string });
        await this.prisma.voiceCall.update({ where: { id: call.id }, data: { appointmentId: a.id } });
        return { ok: true, data: { cancelled: true, appointmentNumber: a.appointmentNumber } };
      }
      case 'get_faqs': {
        const q = ((input.query as string | undefined) ?? '').toLowerCase();
        const rows = await this.prisma.voiceFaq.findMany({ where: { hospitalId, isActive: true, language: { in: [call.language, 'en'] } }, select: { question: true, answer: true, language: true } });
        const words = q.split(/\s+/).filter((w) => w.length > 2);
        const scored = rows
          .map((r) => ({ ...r, score: words.filter((w) => r.question.toLowerCase().includes(w) || r.answer.toLowerCase().includes(w)).length + (r.language === call.language ? 0.5 : 0) }))
          .filter((r) => !words.length || r.score >= 1)
          .sort((a, b) => b.score - a.score)
          .slice(0, 5);
        return { ok: true, data: { faqs: scored.map(({ question, answer }) => ({ question, answer })) } };
      }
    }
  }

  /** The AI may act only for the caller it identified on this call. */
  private assertCaller(call: CallRow, patientId: string) {
    if (!call.patientId) throw Errors.forbidden('Identify the caller first (phone number and date of birth)', 'CALLER_NOT_IDENTIFIED');
    if (call.patientId !== patientId) throw Errors.forbidden('That is not the caller identified on this call', 'NOT_THE_CALLER');
  }
}

function label(at: Date, tz: string) {
  return new Intl.DateTimeFormat('en-IN', { weekday: 'long', day: 'numeric', month: 'long', hour: 'numeric', minute: '2-digit', hour12: true, timeZone: tz }).format(at);
}

/** Tool inputs are kept for review with phone numbers masked and names reduced to initials. */
function mask(v: unknown): unknown {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return v ?? {};
  return Object.fromEntries(
    Object.entries(v as Record<string, unknown>).map(([k, x]) => [
      k,
      typeof x === 'string' && /phone/i.test(k) ? maskPhone(x) : typeof x === 'string' && /name/i.test(k) && k !== 'tool' ? x.split(/\s+/).map((w) => `${w[0] ?? ''}.`).join(' ') : x,
    ]),
  );
}
