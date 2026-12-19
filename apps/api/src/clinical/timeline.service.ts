import { Injectable } from '@nestjs/common';
import type { TimelineQuery } from '@lumio/validation';
import { PrismaService } from '../common/prisma/prisma.service';
import { CareAccessService } from './care-access.service';
import type { ClinicalCtx } from './context';

export type TimelineKind = 'appointment' | 'visit' | 'consultation' | 'diagnosis' | 'vital' | 'prescription' | 'follow_up' | 'referral' | 'allergy' | 'note';

export interface TimelineEvent {
  /** Stable id: `${kind}:${rowId}:${suffix}` */
  id: string;
  kind: TimelineKind;
  event: string;
  at: string;
  hospital: { id: string; name: string };
  title: string;
  detail: string | null;
  ref: { type: string; id: string };
}

interface Scope {
  patientId: string;
  hospitalIds: string[] | null; // null = all hospitals
  kinds: Set<TimelineKind>;
  from?: Date;
  to?: Date;
  /** Patient portal: only what has been released to the patient. */
  patientView: boolean;
  limit: number;
}

const STATUS_WORDS: Record<string, string> = {
  CONFIRMED: 'Appointment booked',
  CHECKED_IN: 'Arrived and checked in',
  IN_CONSULTATION: 'Consultation started',
  COMPLETED: 'Appointment completed',
  CANCELLED: 'Appointment cancelled',
  NO_SHOW: 'Missed appointment',
  RESCHEDULED: 'Appointment moved',
  PENDING: 'Appointment requested',
};

/**
 * The patient journey, assembled only from persisted rows (never generated). Each event links to the
 * record it came from. Hospital-aware: other hospitals appear only with cross-hospital consent.
 */
@Injectable()
export class TimelineService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly care: CareAccessService,
  ) {}

  async forStaff(ctx: ClinicalCtx, patientId: string, q: TimelineQuery) {
    await this.care.assertRead(ctx, patientId, 'timeline', q.breakGlassReason);
    const cross = q.allHospitals && (await this.care.crossHospitalAllowed(patientId));
    const events = await this.build({
      patientId,
      hospitalIds: cross ? null : [ctx.scope.hospitalId],
      kinds: new Set((q.kinds ?? ALL_KINDS) as TimelineKind[]),
      from: q.from ? new Date(`${q.from}T00:00:00Z`) : undefined,
      to: q.to ? new Date(`${q.to}T23:59:59.999Z`) : undefined,
      patientView: false,
      limit: q.limit,
    });
    return { events, crossHospital: cross, crossHospitalRequestedButNotConsented: q.allHospitals && !cross };
  }

  async forPatient(patientId: string, limit = 200) {
    return {
      events: await this.build({
        patientId,
        hospitalIds: null,
        kinds: new Set<TimelineKind>(['appointment', 'visit', 'consultation', 'diagnosis', 'vital', 'prescription', 'follow_up']),
        patientView: true,
        limit,
      }),
    };
  }

  private async build(s: Scope): Promise<TimelineEvent[]> {
    const h = s.hospitalIds ? { hospitalId: { in: s.hospitalIds } } : {};
    const range = (field: string) => (s.from || s.to ? { [field]: { ...(s.from ? { gte: s.from } : {}), ...(s.to ? { lte: s.to } : {}) } } : {});
    const want = (k: TimelineKind) => s.kinds.has(k);
    const hospitals = new Map((await this.prisma.hospital.findMany({ select: { id: true, name: true } })).map((x) => [x.id, x]));
    const hosp = (id: string) => hospitals.get(id) ?? { id, name: 'Unknown hospital' };
    const out: TimelineEvent[] = [];
    const push = (e: Omit<TimelineEvent, 'hospital' | 'at'> & { hospitalId: string; at: Date }) => {
      if (s.from && e.at < s.from) return;
      if (s.to && e.at > s.to) return;
      out.push({ ...e, at: e.at.toISOString(), hospital: hosp(e.hospitalId) });
    };

    const [history, visits, consultations, diagnoses, vitals, prescriptions, followUps, referrals, allergies, notes] = await Promise.all([
      want('appointment')
        ? this.prisma.appointmentStatusHistory.findMany({
            where: { appointment: { patientId: s.patientId, ...h }, ...range('changedAt') },
            include: { appointment: { select: { id: true, hospitalId: true, appointmentNumber: true, startAt: true, source: true, doctor: { select: { user: { select: { fullName: true } } } }, department: { select: { name: true } } } } },
          })
        : [],
      want('visit') ? this.prisma.visit.findMany({ where: { patientId: s.patientId, ...h, ...range('checkedInAt') }, include: { doctor: { select: { user: { select: { fullName: true } } } } } }) : [],
      want('consultation')
        ? this.prisma.consultation.findMany({
            where: { patientId: s.patientId, ...h, ...(s.patientView ? { status: 'FINALIZED', releasedToPatient: true } : {}) },
            include: { doctor: { select: { user: { select: { fullName: true } } } }, versions: { where: { version: { gt: 1 } }, select: { version: true, createdAt: true } } },
          })
        : [],
      want('diagnosis')
        ? this.prisma.diagnosis.findMany({
            where: {
              patientId: s.patientId,
              ...h,
              ...range('createdAt'),
              ...(s.patientView ? { status: { not: 'ENTERED_IN_ERROR' }, consultation: { status: 'FINALIZED', releasedToPatient: true } } : {}),
            },
          })
        : [],
      want('vital') ? this.prisma.vital.findMany({ where: { patientId: s.patientId, ...h, ...range('recordedAt'), ...(s.patientView ? { enteredInError: false } : {}) } }) : [],
      want('prescription')
        ? this.prisma.prescription.findMany({
            where: { patientId: s.patientId, ...h, status: { in: s.patientView ? ['FINALIZED', 'SUPERSEDED', 'CANCELLED'] : ['FINALIZED', 'SUPERSEDED', 'CANCELLED', 'DRAFT'] }, finalizedAt: s.patientView ? { not: null } : undefined },
            include: { _count: { select: { items: true } }, prescriber: { select: { user: { select: { fullName: true } } } } },
          })
        : [],
      want('follow_up') ? this.prisma.followUp.findMany({ where: { patientId: s.patientId, ...h, ...range('createdAt') } }) : [],
      want('referral')
        ? this.prisma.referral.findMany({ where: { patientId: s.patientId, ...h, ...range('createdAt') }, include: { toDepartment: { select: { name: true } }, toDoctor: { select: { user: { select: { fullName: true } } } } } })
        : [],
      // Allergies are shown across hospitals for safety.
      want('allergy') ? this.prisma.allergy.findMany({ where: { patientId: s.patientId, ...range('createdAt') } }) : [],
      want('note') && !s.patientView ? this.prisma.clinicalNote.findMany({ where: { patientId: s.patientId, ...h, ...range('createdAt') }, include: { author: { select: { user: { select: { fullName: true } } } } } }) : [],
    ]);

    for (const r of history) {
      const a = r.appointment;
      push({
        id: `appointment:${r.id}`,
        kind: 'appointment',
        event: `appointment.${r.toStatus.toLowerCase()}`,
        at: r.changedAt,
        hospitalId: a.hospitalId,
        title: STATUS_WORDS[r.toStatus] ?? r.toStatus,
        detail: `${a.appointmentNumber} · ${a.doctor.user.fullName}, ${a.department.name}${r.toStatus === 'CONFIRMED' ? ` · via ${a.source.toLowerCase().replace('_', ' ')}` : ''}`,
        ref: { type: 'Appointment', id: a.id },
      });
    }
    for (const v of visits) {
      push({ id: `visit:${v.id}`, kind: 'visit', event: 'visit.created', at: v.checkedInAt, hospitalId: v.hospitalId, title: `Visit ${v.visitNumber} · token ${v.tokenNumber}`, detail: v.doctor.user.fullName, ref: { type: 'Visit', id: v.id } });
    }
    for (const c of consultations) {
      if (!s.patientView) push({ id: `consultation:${c.id}:start`, kind: 'consultation', event: 'consultation.started', at: c.startedAt, hospitalId: c.hospitalId, title: 'Consultation started', detail: c.doctor.user.fullName, ref: { type: 'Consultation', id: c.id } });
      if (c.finalizedAt) {
        push({
          id: `consultation:${c.id}:final`,
          kind: 'consultation',
          event: 'consultation.finalized',
          at: c.finalizedAt,
          hospitalId: c.hospitalId,
          title: 'Consultation completed',
          detail: `${c.doctor.user.fullName}${c.chiefComplaint ? ` · ${c.chiefComplaint}` : ''}`,
          ref: { type: 'Consultation', id: c.id },
        });
      }
      for (const v of s.patientView ? [] : c.versions) {
        push({ id: `consultation:${c.id}:v${v.version}`, kind: 'consultation', event: 'consultation.amended', at: v.createdAt, hospitalId: c.hospitalId, title: `Consultation amended (version ${v.version})`, detail: null, ref: { type: 'Consultation', id: c.id } });
      }
    }
    for (const d of diagnoses) {
      push({
        id: `diagnosis:${d.id}`,
        kind: 'diagnosis',
        event: 'diagnosis.recorded',
        at: d.createdAt,
        hospitalId: d.hospitalId,
        title: `Diagnosis: ${d.description}${d.icdCode ? ` (${d.icdCode})` : ''}`,
        detail: [d.type.toLowerCase(), d.isPrimary ? 'primary' : null, d.status !== 'ACTIVE' ? d.status.toLowerCase().replace(/_/g, ' ') : null].filter(Boolean).join(' · '),
        ref: { type: 'Diagnosis', id: d.id },
      });
    }
    for (const v of vitals) {
      const parts = [
        v.systolicMmHg ? `BP ${v.systolicMmHg}/${v.diastolicMmHg}` : null,
        v.pulseBpm ? `pulse ${v.pulseBpm}` : null,
        v.temperatureC ? `${Number(v.temperatureC)} °C` : null,
        v.spo2Percent ? `SpO₂ ${v.spo2Percent}%` : null,
        v.weightKg ? `${Number(v.weightKg)} kg` : null,
      ].filter(Boolean);
      push({ id: `vital:${v.id}`, kind: 'vital', event: 'vital.recorded', at: v.recordedAt, hospitalId: v.hospitalId, title: v.enteredInError ? 'Vitals (entered in error)' : 'Vitals recorded', detail: parts.join(', ') || null, ref: { type: 'Vital', id: v.id } });
    }
    for (const p of prescriptions) {
      const at = p.finalizedAt ?? p.createdAt;
      push({
        id: `prescription:${p.id}`,
        kind: 'prescription',
        event: p.status === 'DRAFT' ? 'prescription.drafted' : 'prescription.created',
        at,
        hospitalId: p.hospitalId,
        title: `Prescription ${p.prescriptionNumber}${p.status !== 'FINALIZED' ? ` (${p.status.toLowerCase()})` : ''}`,
        detail: `${p._count.items} medicine${p._count.items === 1 ? '' : 's'} · ${p.prescriber.user.fullName}`,
        ref: { type: 'Prescription', id: p.id },
      });
    }
    for (const f of followUps) {
      push({ id: `follow_up:${f.id}`, kind: 'follow_up', event: 'follow_up.planned', at: f.createdAt, hospitalId: f.hospitalId, title: `Follow-up advised for ${f.recommendedDate.toISOString().slice(0, 10)}`, detail: f.status.toLowerCase(), ref: { type: 'FollowUp', id: f.id } });
    }
    for (const r of referrals) {
      push({
        id: `referral:${r.id}`,
        kind: 'referral',
        event: 'referral.created',
        at: r.createdAt,
        hospitalId: r.hospitalId,
        title: `Referred to ${r.toDoctor?.user.fullName ?? r.toDepartment?.name ?? r.externalFacility ?? 'another clinician'}`,
        detail: `${r.urgency.toLowerCase()} · ${r.status.toLowerCase()}`,
        ref: { type: 'Referral', id: r.id },
      });
    }
    for (const a of allergies) {
      push({ id: `allergy:${a.id}`, kind: 'allergy', event: 'allergy.recorded', at: a.createdAt, hospitalId: a.hospitalId, title: `Allergy: ${a.allergen}`, detail: `${a.severity.toLowerCase()}${a.status !== 'ACTIVE' ? ` · ${a.status.toLowerCase().replace(/_/g, ' ')}` : ''}`, ref: { type: 'Allergy', id: a.id } });
    }
    for (const n of notes) {
      push({ id: `note:${n.id}`, kind: 'note', event: n.addendumToId ? 'note.addendum' : 'note.created', at: n.createdAt, hospitalId: n.hospitalId, title: n.addendumToId ? 'Addendum' : 'Clinical note', detail: n.author.user.fullName, ref: { type: 'ClinicalNote', id: n.id } });
    }
    // Newest first; ties broken by id so the order is stable.
    out.sort((a, b) => (a.at === b.at ? a.id.localeCompare(b.id) : a.at < b.at ? 1 : -1));
    return out.slice(0, s.limit);
  }
}

const ALL_KINDS: TimelineKind[] = ['appointment', 'visit', 'consultation', 'diagnosis', 'vital', 'prescription', 'follow_up', 'referral', 'allergy', 'note'];
