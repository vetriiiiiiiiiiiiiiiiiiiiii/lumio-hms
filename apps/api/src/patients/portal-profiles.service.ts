import { HttpStatus, Inject, Injectable } from '@nestjs/common';
import { nextReadableId, Prisma } from '@lumio/db';
import type { PortalProfile } from '@lumio/types';
import type { AddFamilyProfileInput, PortalHealthInput } from '@lumio/validation';
import { AuditService } from '../audit/audit.service';
import { APP_CONFIG, type AppConfig } from '../common/config/env';
import { AppException, Errors } from '../common/http/app-exception';
import type { AuthContext, ClientInfo } from '../common/http/request-context';
import { PrismaService } from '../common/prisma/prisma.service';
import { portalProfileWhere } from '../common/auth/portal-profile';
import { loadHealthProfile, saveHealthProfile } from '../clinical/health-profile';
import { normalizeName } from './duplicates';
import { normalizePhone } from '@lumio/shared-utils';

/** An account holds its own profile and up to two family members: 3 in all (also enforced in the database). */
export const MAX_PROFILES = 3;

const PROFILE_SELECT = { relationship: true, createdAt: true, patient: { select: { id: true, globalPatientId: true, fullName: true, dateOfBirth: true, gender: true } } } as const;
type Row = Prisma.PatientPortalAccountGetPayload<{ select: typeof PROFILE_SELECT }>;

const view = (r: Row): PortalProfile => ({
  id: r.patient.id,
  globalPatientId: r.patient.globalPatientId,
  fullName: r.patient.fullName,
  relationship: r.relationship,
  dateOfBirth: r.patient.dateOfBirth.toISOString().slice(0, 10),
  gender: r.patient.gender,
});

/**
 * Family profiles: one portal account (one mobile number) books for and sees the records of up to
 * three people, for example father, mother and son. Each person is a separate patient with their own
 * global patient ID and records; they share the holder's mobile number and sign-in. A new profile is
 * always a new patient identity: existing records with the same number are never claimed
 * automatically, because the account's mobile number is not proof of who those records belong to.
 */
@Injectable()
export class PortalProfilesService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
  ) {}

  async list(auth: AuthContext): Promise<PortalProfile[]> {
    const rows = await this.prisma.patientPortalAccount.findMany({ where: { userId: auth.userId }, select: PROFILE_SELECT, orderBy: { createdAt: 'asc' } });
    return rows.sort((a, b) => Number(b.relationship === 'SELF') - Number(a.relationship === 'SELF')).map(view);
  }

  private async activeProfile(auth: AuthContext) {
    const a = await this.prisma.patientPortalAccount.findFirst({ where: portalProfileWhere(auth), select: { patientId: true } });
    if (!a) throw Errors.notFound('Patient profile');
    return a.patientId;
  }

  async health(auth: AuthContext) {
    return { profile: await loadHealthProfile(this.prisma, await this.activeProfile(auth)) };
  }

  /** Blank contact details leave what is on file; the health answers are replaced as a whole. */
  async saveHealth(auth: AuthContext, input: PortalHealthInput, client: ClientInfo) {
    const patientId = await this.activeProfile(auth);
    const phone = input.emergencyContactPhone ? normalizePhone(input.emergencyContactPhone) : null;
    if (input.emergencyContactPhone && !phone) throw Errors.badRequest('Enter a valid emergency contact phone', 'VALIDATION_FAILED');
    return this.prisma.$transaction(async (tx) => {
      const about = { gender: input.gender, addressLine1: input.addressLine1, city: input.city, state: input.state, postalCode: input.postalCode };
      const changed = Object.entries(about).filter(([, v]) => v !== undefined).map(([k]) => k);
      if (changed.length) await tx.patient.update({ where: { id: patientId }, data: about });
      if (phone && input.emergencyContactName) {
        const data = { value: input.emergencyContactPhone!, normalizedValue: phone, name: input.emergencyContactName, relationship: input.emergencyContactRelationship ?? null };
        const old = await tx.patientContact.findFirst({ where: { patientId, type: 'EMERGENCY_CONTACT' }, orderBy: { createdAt: 'desc' }, select: { id: true } });
        if (old) await tx.patientContact.update({ where: { id: old.id }, data });
        else await tx.patientContact.create({ data: { patientId, type: 'EMERGENCY_CONTACT', ...data } });
        changed.push('emergencyContact');
      }
      const profile = await saveHealthProfile(tx, patientId, input, { userId: auth.userId, via: 'PATIENT' });
      await this.audit.record({ actorType: 'PATIENT', actorUserId: auth.userId, action: 'patient.health_profile_updated', entityType: 'Patient', entityId: patientId, metadata: { via: 'PATIENT', changed, allergies: profile.allergies.length }, ...client }, tx);
      return { profile };
    });
  }

  async add(auth: AuthContext, input: AddFamilyProfileInput, client: ClientInfo): Promise<PortalProfile> {
    if (new Date(`${input.dateOfBirth}T00:00:00Z`) > new Date()) {
      throw new AppException(HttpStatus.BAD_REQUEST, 'VALIDATION_FAILED', 'Date of birth cannot be in the future', [{ path: 'dateOfBirth', message: 'Date of birth cannot be in the future' }]);
    }
    const existing = await this.prisma.patientPortalAccount.findMany({ where: { userId: auth.userId }, select: { ...PROFILE_SELECT, patient: { select: { ...PROFILE_SELECT.patient.select, contacts: { where: { type: 'PHONE', isPrimary: true }, select: { value: true, normalizedValue: true } } } } } });
    const self = existing.find((r) => r.relationship === 'SELF');
    if (!self) throw Errors.notFound('Patient profile');
    if (existing.length >= MAX_PROFILES) throw this.limit();
    const sameName = normalizeName(input.fullName);
    if (existing.some((r) => normalizeName(r.patient.fullName) === sameName && r.patient.dateOfBirth.toISOString().slice(0, 10) === input.dateOfBirth)) {
      throw Errors.conflict('This person is already one of your profiles', 'FAMILY_PROFILE_EXISTS');
    }
    const phone = self.patient.contacts[0];
    if (!phone) throw Errors.badRequest('Add a mobile number to your own profile first', 'PHONE_REQUIRED');

    try {
      const created = await this.prisma.$transaction(async (tx) => {
        const patient = await tx.patient.create({
          data: {
            globalPatientId: await nextReadableId(tx, 'PATIENT'),
            fullName: input.fullName,
            dateOfBirth: new Date(`${input.dateOfBirth}T00:00:00Z`),
            gender: input.gender,
            registrationSource: 'PORTAL',
            contacts: { create: [{ type: 'PHONE', value: phone.value, normalizedValue: phone.normalizedValue, isPrimary: true }] },
            consents: { create: { type: 'REGISTRATION_TERMS', status: 'GRANTED', version: this.config.CONSENT_TERMS_VERSION, source: 'PORTAL' } },
          },
          select: { id: true },
        });
        const link = await tx.patientPortalAccount.create({ data: { patientId: patient.id, userId: auth.userId, relationship: input.relationship }, select: PROFILE_SELECT });
        await this.audit.record(
          { actorType: 'PATIENT', actorUserId: auth.userId, action: 'patient.family_profile_added', entityType: 'Patient', entityId: patient.id, metadata: { relationship: input.relationship, holderPatientId: self.patient.id, authorityConfirmed: true }, ...client },
          tx,
        );
        return link;
      });
      return view(created);
    } catch (e) {
      // Two profiles added at the same moment: the database lets only one through.
      if (String((e as Error).message).includes('patient_portal_accounts_max_3') || String((e as Error).message).includes('at most 3 patient profiles')) throw this.limit();
      throw e;
    }
  }

  private limit() {
    return Errors.conflict(`An account can hold at most ${MAX_PROFILES} profiles (you and two family members)`, 'FAMILY_PROFILE_LIMIT');
  }
}
