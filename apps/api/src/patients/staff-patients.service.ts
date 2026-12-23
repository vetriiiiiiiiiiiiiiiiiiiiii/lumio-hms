import { HttpStatus, Inject, Injectable } from '@nestjs/common';
import { nextReadableId, Prisma, type Patient } from '@lumio/db';
import { normalizePhone, parseReadableId } from '@lumio/shared-utils';
import type { DuplicateCheckInput, MergeDecisionInput, MergeRequestInput, PatientSearchInput, PatientUpdateInput, StaffPatientRegistrationInput } from '@lumio/validation';
import { AuditService } from '../audit/audit.service';
import { APP_CONFIG, type AppConfig } from '../common/config/env';
import { AppException, Errors } from '../common/http/app-exception';
import type { AuthContext, ClientInfo, HospitalScope } from '../common/http/request-context';
import { dbScope } from '../common/prisma/db-scope';
import { mergeHealthProfiles, saveHealthProfile } from '../clinical/health-profile';
import { PrismaService } from '../common/prisma/prisma.service';
import { DUPLICATE_THRESHOLD, normalizeName, scoreCandidate, type DuplicateReason } from './duplicates';

const SUMMARY_SELECT = {
  id: true,
  globalPatientId: true,
  fullName: true,
  dateOfBirth: true,
  gender: true,
  status: true,
  city: true,
  mergedIntoId: true,
  createdAt: true,
  contacts: { where: { type: { in: ['PHONE', 'EMAIL'] } }, select: { type: true, value: true, normalizedValue: true, isPrimary: true } },
  portalAccount: { select: { relationship: true } },
} satisfies Prisma.PatientSelect;

type SummaryRow = Prisma.PatientGetPayload<{ select: typeof SUMMARY_SELECT }>;

/** Masks a phone to its last 4 digits for search lists; full details need the profile view (audited). */
const maskPhone = (v: string) => (v.length > 4 ? `••••••${v.slice(-4)}` : v);

export function toSummary(p: SummaryRow, opts: { mask: boolean } = { mask: true }) {
  const phone = p.contacts.find((c) => c.type === 'PHONE' && c.isPrimary) ?? p.contacts.find((c) => c.type === 'PHONE');
  const email = p.contacts.find((c) => c.type === 'EMAIL' && c.isPrimary) ?? p.contacts.find((c) => c.type === 'EMAIL');
  return {
    id: p.id,
    globalPatientId: p.globalPatientId,
    fullName: p.fullName,
    dateOfBirth: p.dateOfBirth.toISOString().slice(0, 10),
    gender: p.gender,
    status: p.status,
    city: p.city,
    mergedIntoId: p.mergedIntoId,
    phone: phone ? (opts.mask ? maskPhone(phone.value) : phone.value) : null,
    email: email ? (opts.mask ? email.value.replace(/^(.).*(@.*)$/, '$1•••$2') : email.value) : null,
    registeredAt: p.createdAt.toISOString(),
    /** Family profile on a shared portal account (SELF = the account holder); null when not on the portal. */
    familyRelationship: p.portalAccount?.relationship ?? null,
  };
}

export interface DuplicateCandidate {
  patient: ReturnType<typeof toSummary>;
  score: number;
  reasons: DuplicateReason[];
}

@Injectable()
export class StaffPatientsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
  ) {}

  private auditEntry(scope: HospitalScope, auth: AuthContext, client: ClientInfo, action: string, entityId: string | null, metadata?: Prisma.InputJsonValue) {
    return {
      actorType: 'USER' as const,
      actorUserId: auth.userId,
      action,
      entityType: 'Patient',
      entityId,
      hospitalId: scope.hospitalId,
      organizationId: scope.organizationId,
      accessVia: scope.via,
      ...client,
      ...(metadata !== undefined ? { metadata } : {}),
    };
  }

  // ─────────── Duplicate detection ───────────

  async findDuplicates(input: DuplicateCheckInput, excludeId?: string): Promise<DuplicateCandidate[]> {
    const phone = input.phone ? normalizePhone(input.phone) : null;
    const email = input.email?.toLowerCase() ?? null;
    const dob = new Date(`${input.dateOfBirth}T00:00:00Z`);
    const or: Prisma.PatientWhereInput[] = [{ dateOfBirth: dob }];
    if (phone) or.push({ contacts: { some: { type: 'PHONE', normalizedValue: phone } } });
    if (email) or.push({ contacts: { some: { type: 'EMAIL', normalizedValue: email } } });
    const rows = await this.prisma.patient.findMany({
      where: { status: { not: 'MERGED' }, OR: or, ...(excludeId ? { id: { not: excludeId } } : {}) },
      select: SUMMARY_SELECT,
      take: 200,
    });
    return rows
      .map((p) => {
        const s = scoreCandidate(
          { fullName: input.fullName, dateOfBirth: input.dateOfBirth, phone, email },
          {
            id: p.id,
            fullName: p.fullName,
            dateOfBirth: p.dateOfBirth.toISOString().slice(0, 10),
            phones: p.contacts.filter((c) => c.type === 'PHONE').map((c) => c.normalizedValue),
            emails: p.contacts.filter((c) => c.type === 'EMAIL').map((c) => c.normalizedValue),
          },
        );
        return { patient: toSummary(p), score: s.score, reasons: s.reasons };
      })
      .filter((c) => c.score >= DUPLICATE_THRESHOLD)
      .sort((a, b) => b.score - a.score)
      .slice(0, 10);
  }

  // ─────────── Registration ───────────

  async register(scope: HospitalScope, auth: AuthContext, input: StaffPatientRegistrationInput, client: ClientInfo) {
    const phone = normalizePhone(input.phone);
    if (!phone) throw Errors.badRequest('Enter a valid phone number', 'VALIDATION_FAILED');
    if (new Date(`${input.dateOfBirth}T00:00:00Z`) > new Date()) throw Errors.badRequest('Date of birth cannot be in the future', 'VALIDATION_FAILED');
    const emergencyPhone = input.emergencyContactPhone ? normalizePhone(input.emergencyContactPhone) : null;
    if (input.emergencyContactPhone && !emergencyPhone) throw Errors.badRequest('Enter a valid emergency contact phone', 'VALIDATION_FAILED');

    const candidates = await this.findDuplicates({ fullName: input.fullName, dateOfBirth: input.dateOfBirth, phone: input.phone, email: input.email });
    if (candidates.length && !input.acknowledgePossibleDuplicates) {
      throw new AppException(HttpStatus.CONFLICT, 'POSSIBLE_DUPLICATE', 'This patient may already be registered. Check the possible matches before creating a new record.', { candidates });
    }

    return this.prisma.$transaction(async (tx) => {
      const contacts: Prisma.PatientContactCreateWithoutPatientInput[] = [{ type: 'PHONE', value: input.phone, normalizedValue: phone, isPrimary: true }];
      if (input.email) contacts.push({ type: 'EMAIL', value: input.email, normalizedValue: input.email, isPrimary: true });
      if (input.emergencyContactName && emergencyPhone) {
        contacts.push({ type: 'EMERGENCY_CONTACT', value: input.emergencyContactPhone!, normalizedValue: emergencyPhone, name: input.emergencyContactName, relationship: input.emergencyContactRelationship ?? null });
      }
      const patient = await tx.patient.create({
        data: {
          globalPatientId: await nextReadableId(tx, 'PATIENT'),
          fullName: input.fullName,
          dateOfBirth: new Date(`${input.dateOfBirth}T00:00:00Z`),
          gender: input.gender ?? null,
          registrationSource: input.source,
          registeredAtHospitalId: scope.hospitalId,
          registeredById: auth.userId,
          preferredLanguage: input.preferredLanguage ?? null,
          addressLine1: input.addressLine1 ?? null,
          city: input.city ?? null,
          state: input.state ?? null,
          postalCode: input.postalCode ?? null,
          contacts: { create: contacts },
          consents: { create: { type: 'REGISTRATION_TERMS', status: 'GRANTED', version: this.config.CONSENT_TERMS_VERSION, source: input.source, hospitalId: scope.hospitalId, capturedById: auth.userId } },
        },
        select: SUMMARY_SELECT,
      });
      if (input.health) await saveHealthProfile(tx, patient.id, input.health, { userId: auth.userId, via: 'STAFF' });
      await this.audit.record(this.auditEntry(scope, auth, client, 'patient.registered', patient.id, { source: input.source, healthQuestions: Boolean(input.health), duplicatesAcknowledged: candidates.length }), tx);
      return { patient: toSummary(patient, { mask: false }), possibleDuplicatesAcknowledged: candidates.length };
    });
  }

  // ─────────── Search and profile ───────────

  async search(scope: HospitalScope, auth: AuthContext, q: PatientSearchInput, client: ClientInfo) {
    const term = q.q.trim();
    let where: Prisma.PatientWhereInput;
    let queryType: string;
    const readable = parseReadableId(term);
    const digits = term.replace(/\D/g, '');
    if (readable?.kind === 'PATIENT') {
      queryType = 'patient_id';
      where = { globalPatientId: term.toUpperCase() };
    } else if (term.includes('@')) {
      queryType = 'email';
      where = { contacts: { some: { type: 'EMAIL', normalizedValue: term.toLowerCase() } } };
    } else if (digits.length >= 8 && digits.length === term.replace(/[\s+-]/g, '').length) {
      queryType = 'phone';
      const phone = normalizePhone(term);
      where = { contacts: { some: { type: { in: ['PHONE', 'EMERGENCY_CONTACT'] }, normalizedValue: phone ?? digits } } };
    } else {
      queryType = 'name';
      const tokens = normalizeName(term).split(' ').filter(Boolean);
      if (!tokens.length) throw Errors.badRequest('Type a name, phone number, email or patient ID', 'VALIDATION_FAILED');
      where = { AND: tokens.map((t) => ({ fullName: { contains: t, mode: 'insensitive' as const } })) };
    }
    if (q.dateOfBirth) where = { AND: [where, { dateOfBirth: new Date(`${q.dateOfBirth}T00:00:00Z`) }] };
    const [rows, total] = await this.prisma.$transaction([
      this.prisma.patient.findMany({ where, select: SUMMARY_SELECT, orderBy: [{ status: 'asc' }, { fullName: 'asc' }], skip: (q.page - 1) * q.pageSize, take: q.pageSize }),
      this.prisma.patient.count({ where }),
    ]);
    // Searches are audited without the search text (it can be a phone number or name).
    await this.audit.record(this.auditEntry(scope, auth, client, 'patient.searched', null, { queryType, results: total }));
    return { items: rows.map((r) => toSummary(r)), page: q.page, pageSize: q.pageSize, total };
  }

  async profile(scope: HospitalScope, auth: AuthContext, patientId: string, client: ClientInfo) {
    const p = await this.prisma.patient.findUnique({
      where: { id: patientId },
      include: {
        contacts: { orderBy: { createdAt: 'asc' } },
        identifiers: { select: { id: true, type: true, value: true, issuer: true, verifiedAt: true } },
        consents: { orderBy: { grantedAt: 'desc' }, select: { id: true, type: true, status: true, version: true, grantedAt: true, withdrawnAt: true, source: true } },
        portalAccount: { select: { id: true } },
        mergedInto: { select: { id: true, globalPatientId: true, fullName: true } },
        registeredAt: { select: { id: true, name: true } },
      },
    });
    if (!p) throw Errors.notFound('Patient');
    const appointments = await this.prisma.appointment.findMany({
      where: { patientId, hospitalId: scope.hospitalId },
      orderBy: { startAt: 'desc' },
      take: 10,
      select: { id: true, appointmentNumber: true, startAt: true, status: true, source: true, doctor: { select: { user: { select: { fullName: true } } } }, department: { select: { name: true } } },
    });
    await this.audit.record(this.auditEntry(scope, auth, client, 'patient.viewed', p.id));
    return {
      id: p.id,
      globalPatientId: p.globalPatientId,
      fullName: p.fullName,
      dateOfBirth: p.dateOfBirth.toISOString().slice(0, 10),
      gender: p.gender,
      status: p.status,
      preferredLanguage: p.preferredLanguage,
      addressLine1: p.addressLine1,
      city: p.city,
      state: p.state,
      postalCode: p.postalCode,
      registrationSource: p.registrationSource,
      registeredAt: p.registeredAt,
      createdAt: p.createdAt.toISOString(),
      hasPortalAccount: !!p.portalAccount,
      mergedInto: p.mergedInto,
      contacts: p.contacts.map((c) => ({ id: c.id, type: c.type, value: c.value, name: c.name, relationship: c.relationship, isPrimary: c.isPrimary, verified: !!c.verifiedAt })),
      identifiers: p.identifiers,
      consents: p.consents,
      recentAppointments: appointments.map((a) => ({ id: a.id, appointmentNumber: a.appointmentNumber, startAt: a.startAt.toISOString(), status: a.status, source: a.source, doctorName: a.doctor.user.fullName, department: a.department.name })),
    };
  }

  async update(scope: HospitalScope, auth: AuthContext, patientId: string, input: PatientUpdateInput, client: ClientInfo) {
    const { reason, ...changes } = input;
    if (changes.dateOfBirth && new Date(`${changes.dateOfBirth}T00:00:00Z`) > new Date()) throw Errors.badRequest('Date of birth cannot be in the future', 'VALIDATION_FAILED');
    return this.prisma.$transaction(async (tx) => {
      const p = await tx.patient.findUnique({ where: { id: patientId } });
      if (!p) throw Errors.notFound('Patient');
      if (p.status === 'MERGED') throw Errors.conflict('This record was merged. Edit the surviving record instead.', 'PATIENT_MERGED');
      const data: Prisma.PatientUpdateInput = {
        ...changes,
        ...(changes.dateOfBirth ? { dateOfBirth: new Date(`${changes.dateOfBirth}T00:00:00Z`) } : {}),
      };
      const changed = Object.keys(changes).filter((k) => {
        const before = (p as Record<string, unknown>)[k];
        const after = (changes as Record<string, unknown>)[k];
        if (before instanceof Date) return before.toISOString().slice(0, 10) !== after;
        return (before ?? null) !== (after ?? null);
      });
      if (!changed.length) throw Errors.badRequest('Nothing changed', 'NO_CHANGES');
      await tx.patient.update({ where: { id: patientId }, data });
      await this.audit.record(this.auditEntry(scope, auth, client, 'patient.updated', patientId, { fields: changed, reason }), tx);
      return { updated: changed };
    });
  }

  // ─────────── Merge workflow ───────────

  async requestMerge(scope: HospitalScope, auth: AuthContext, input: MergeRequestInput, client: ClientInfo) {
    const [a, b] = await Promise.all([
      this.prisma.patient.findUnique({ where: { id: input.survivingPatientId } }),
      this.prisma.patient.findUnique({ where: { id: input.mergedPatientId } }),
    ]);
    if (!a || !b) throw Errors.notFound('Patient');
    if (a.status === 'MERGED' || b.status === 'MERGED') throw Errors.conflict('One of these records is already merged', 'PATIENT_MERGED');
    try {
      return await this.prisma.$transaction(async (tx) => {
        const r = await tx.patientMergeRequest.create({
          data: { hospitalId: scope.hospitalId, survivingPatientId: a.id, mergedPatientId: b.id, reason: input.reason, requestedById: auth.userId },
        });
        await this.audit.record({ ...this.auditEntry(scope, auth, client, 'patient.merge_requested', b.id, { mergeRequestId: r.id, survivingPatientId: a.id }), entityType: 'Patient' }, tx);
        return r;
      });
    } catch (e) {
      if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002') throw Errors.conflict('A merge request for this record is already waiting for approval', 'MERGE_ALREADY_REQUESTED');
      throw e;
    }
  }

  async listMergeRequests(scope: HospitalScope, status?: 'REQUESTED' | 'APPROVED' | 'REJECTED') {
    const rows = await this.prisma.patientMergeRequest.findMany({
      where: { hospitalId: scope.hospitalId, ...(status ? { status } : {}) },
      include: { survivingPatient: { select: SUMMARY_SELECT }, mergedPatient: { select: SUMMARY_SELECT } },
      orderBy: { createdAt: 'desc' },
      take: 100,
    });
    return rows.map((r) => ({
      id: r.id,
      status: r.status,
      reason: r.reason,
      requestedById: r.requestedById,
      decidedById: r.decidedById,
      decidedAt: r.decidedAt?.toISOString() ?? null,
      decisionNote: r.decisionNote,
      createdAt: r.createdAt.toISOString(),
      survivingPatient: toSummary(r.survivingPatient),
      mergedPatient: toSummary(r.mergedPatient),
    }));
  }

  async decideMerge(scope: HospitalScope, auth: AuthContext, requestId: string, input: MergeDecisionInput, client: ClientInfo) {
    return dbScope.widen('all', async () => {
      return this.prisma.$transaction(async (tx) => {
        await tx.$queryRaw`SELECT id FROM patient_merge_requests WHERE id = ${requestId}::uuid FOR UPDATE`;
        const r = await tx.patientMergeRequest.findFirst({ where: { id: requestId, hospitalId: scope.hospitalId } });
        if (!r) throw Errors.notFound('Merge request');
        if (r.status !== 'REQUESTED') throw Errors.conflict('This merge request was already decided', 'ALREADY_DECIDED');
        if (r.requestedById === auth.userId) throw Errors.forbidden('A different person must approve a merge you requested', 'SAME_PERSON_APPROVAL');

        if (input.decision === 'REJECT') {
          await tx.patientMergeRequest.update({ where: { id: r.id }, data: { status: 'REJECTED', decidedById: auth.userId, decidedAt: new Date(), decisionNote: input.note ?? null } });
          await this.audit.record(this.auditEntry(scope, auth, client, 'patient.merge_rejected', r.mergedPatientId, { mergeRequestId: r.id }), tx);
          return { status: 'REJECTED' as const };
        }

        await tx.$queryRaw`SELECT id FROM patients WHERE id IN (${r.survivingPatientId}::uuid, ${r.mergedPatientId}::uuid) ORDER BY id FOR UPDATE`;
        const survivor = await tx.patient.findUniqueOrThrow({ where: { id: r.survivingPatientId }, include: { portalAccount: true } });
        const merged = await tx.patient.findUniqueOrThrow({ where: { id: r.mergedPatientId }, include: { portalAccount: true, contacts: true, identifiers: true, consents: true } });
        if (survivor.status === 'MERGED' || merged.status === 'MERGED') throw Errors.conflict('One of these records is already merged', 'PATIENT_MERGED');
        if (survivor.portalAccount && merged.portalAccount) {
          throw Errors.conflict('Both records have a patient portal login. One login must be closed before they can be merged.', 'PORTAL_ACCOUNT_CONFLICT');
        }
        const clash = await tx.$queryRaw<{ n: number }[]>`
          SELECT count(*)::int AS n FROM appointments a JOIN appointments b ON a."slotId" = b."slotId"
          WHERE a."patientId" = ${survivor.id}::uuid AND b."patientId" = ${merged.id}::uuid
            AND a.status IN ('PENDING','CONFIRMED','CHECKED_IN','IN_CONSULTATION','COMPLETED')
            AND b.status IN ('PENDING','CONFIRMED','CHECKED_IN','IN_CONSULTATION','COMPLETED')`;
        if ((clash[0]?.n ?? 0) > 0) throw Errors.conflict('Both records are booked into the same slot. Cancel one booking first.', 'APPOINTMENT_CONFLICT');

        const snapshot = JSON.parse(JSON.stringify({ patient: { ...merged, portalAccount: undefined }, portalAccountId: merged.portalAccount?.id ?? null })) as Prisma.InputJsonValue;
        const moved = {
          contacts: (await tx.patientContact.updateMany({ where: { patientId: merged.id }, data: { patientId: survivor.id, isPrimary: false } })).count,
          identifiers: (await tx.patientIdentifier.updateMany({ where: { patientId: merged.id }, data: { patientId: survivor.id } })).count,
          consents: (await tx.patientConsent.updateMany({ where: { patientId: merged.id }, data: { patientId: survivor.id } })).count,
          appointments: (await tx.appointment.updateMany({ where: { patientId: merged.id }, data: { patientId: survivor.id } })).count,
          visits: (await tx.visit.updateMany({ where: { patientId: merged.id }, data: { patientId: survivor.id } })).count,
        };
        // Safety first: every allergy, condition and health answer of the closed record follows the person.
        const known = new Set((await tx.allergy.findMany({ where: { patientId: survivor.id, status: 'ACTIVE' }, select: { allergen: true } })).map((a) => a.allergen.trim().toLowerCase()));
        const theirs = await tx.allergy.findMany({ where: { patientId: merged.id, status: { not: 'ENTERED_IN_ERROR' } }, select: { id: true, allergen: true, status: true } });
        const carried = theirs.filter((a) => a.status !== 'ACTIVE' || !known.has(a.allergen.trim().toLowerCase()));
        const allergies = (await tx.allergy.updateMany({ where: { id: { in: carried.map((a) => a.id) } }, data: { patientId: survivor.id } })).count;
        const medicalHistory = (await tx.medicalHistoryEntry.updateMany({ where: { patientId: merged.id }, data: { patientId: survivor.id } })).count;
        await mergeHealthProfiles(tx, survivor.id, merged.id);
        await tx.appointmentSlotHold.updateMany({ where: { patientId: merged.id, status: 'ACTIVE' }, data: { status: 'RELEASED' } });
        if (merged.portalAccount) await tx.patientPortalAccount.update({ where: { id: merged.portalAccount.id }, data: { patientId: survivor.id } });
        await tx.patient.update({ where: { id: merged.id }, data: { status: 'MERGED', mergedIntoId: survivor.id } });
        await tx.patientMergeHistory.create({ data: { survivingPatientId: survivor.id, mergedPatientId: merged.id, reason: r.reason, requestedById: r.requestedById, approvedById: auth.userId, snapshot } });
        await tx.patientMergeRequest.update({ where: { id: r.id }, data: { status: 'APPROVED', decidedById: auth.userId, decidedAt: new Date(), decisionNote: input.note ?? null } });
        await this.audit.record(this.auditEntry(scope, auth, client, 'patient.merged', merged.id, { mergeRequestId: r.id, survivingPatientId: survivor.id, moved: { ...moved, allergies, medicalHistory } }), tx);
        return { status: 'APPROVED' as const, survivingPatientId: survivor.id, moved };
      });
    });
  }
}

export type { Patient };
