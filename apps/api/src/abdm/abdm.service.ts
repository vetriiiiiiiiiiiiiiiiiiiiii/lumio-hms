import { createHash, randomInt, randomUUID } from 'node:crypto';
import { lookup } from 'node:dns/promises';
import { isIP } from 'node:net';
import { HttpStatus, Inject, Injectable, Logger } from '@nestjs/common';
import { Prisma } from '@lumio/db';
import { maskPhone } from '@lumio/shared-utils';
import { AuditService } from '../audit/audit.service';
import { APP_CONFIG, type AppConfig } from '../common/config/env';
import { CryptoService } from '../common/crypto/crypto.service';
import { AppException, Errors } from '../common/http/app-exception';
import { PrismaService } from '../common/prisma/prisma.service';
import type { FhirInput } from '../interop/fhir';
import { InteropService } from '../interop/interop.service';
import { SmsProvider } from '../notifications/channels';
import { documentFor, HI_TYPES, hiTypesOf, type HiType } from './abdm-fhir';
import { encryptForHiu, generateSenderKeys, KEY_PARAMETERS, parsePublicKey } from './fidelius';
import { AbdmGateway, GatewayTokenVerifier, INBOUND, OUTBOUND, unverifiedClaims, type InboundKind } from './gateway';
import {
  consentNotifySchema, discoverSchema, hiRequestSchema, linkConfirmSchema, linkInitSchema, onAddCareContextSchema, onGenerateTokenSchema,
  type ConsentNotifyMsg, type DiscoverMsg, type HiRequestMsg, type LinkConfirmMsg, type LinkInitMsg,
} from './messages';

const OTP_TTL_MS = 10 * 60_000;
const OTP_MAX_ATTEMPTS = 5;
const MAX_ATTEMPTS = 5;
const MAX_CARE_CONTEXTS = 50;

type Hospital = { id: string; organizationId: string; name: string; abdmHipId: string };
type CareVisit = { id: string; visitNumber: string; display: string; checkedInAt: Date; hiTypes: HiType[]; input: FhirInput };

const genderCode = (g: string | null | undefined) => ({ MALE: 'M', FEMALE: 'F', OTHER: 'O' })[g ?? ''] ?? 'U';
const normName = (s: string) => s.normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
const digits = (s: string) => s.replace(/\D/g, '');
const errBody = (code: string, message: string) => ({ error: { code, message } });

/** Private, loopback and link-local addresses an HIU push URL must never reach. */
export function privateAddress(ip: string): boolean {
  if (isIP(ip) === 4) {
    const [a, b] = ip.split('.').map(Number) as [number, number];
    return a === 10 || a === 127 || a === 0 || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 100 && b >= 64 && b <= 127);
  }
  const v = ip.toLowerCase();
  return v === '::1' || v === '::' || v.startsWith('fc') || v.startsWith('fd') || v.startsWith('fe80') || v.startsWith('::ffff:');
}

/**
 * ABDM Health Information Provider (Milestone 2): patients find and link their visits from an ABDM
 * PHR app (OTP to the phone on file), staff can link visits to a recorded ABHA address, and
 * records go out only under a consent artefact the consent manager sends, encrypted for the
 * requesting HIU. Every gateway call is answered later through the on-* APIs.
 */
@Injectable()
export class AbdmService {
  private readonly logger = new Logger(AbdmService.name);
  readonly gateway: AbdmGateway;
  readonly verifier: GatewayTokenVerifier;

  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly crypto: CryptoService,
    private readonly interop: InteropService,
    private readonly sms: SmsProvider,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
  ) {
    this.gateway = new AbdmGateway({ baseUrl: config.ABDM_GATEWAY_URL, clientId: config.ABDM_CLIENT_ID, clientSecret: config.ABDM_CLIENT_SECRET, cmId: config.ABDM_CM_ID });
    this.verifier = new GatewayTokenVerifier(config.ABDM_GATEWAY_JWKS_URL);
  }

  get connected(): boolean {
    return this.gateway.configured && this.verifier.configured;
  }

  async status() {
    const hips = await this.prisma.hospital.count({ where: { abdmHipId: { not: null } } });
    if (!this.connected) return { connected: false as const, role: 'HIP', hospitalsRegistered: hips, needs: 'ABDM_GATEWAY_URL, ABDM_CLIENT_ID, ABDM_CLIENT_SECRET and ABDM_GATEWAY_JWKS_URL, plus each hospital\'s HIP id' };
    return { connected: true as const, role: 'HIP', gateway: new URL(this.config.ABDM_GATEWAY_URL!).host, cmId: this.config.ABDM_CM_ID, hospitalsRegistered: hips, linkOtpSms: Boolean(this.config.ABDM_OTP_SMS_TEMPLATE_ID && this.sms.configured) };
  }

  // ───────────────────────── Inbox ─────────────────────────

  /** Stores a verified gateway call once (by REQUEST-ID). Returns the row id, or null for a repeat. */
  async receive(kind: InboundKind, requestId: string, hipId: string | undefined, body: unknown): Promise<string | null> {
    try {
      const row = await this.prisma.abdmInboundMessage.create({ data: { kind, requestId, hipId: hipId ?? null, body: body as Prisma.InputJsonValue }, select: { id: true } });
      return row.id;
    } catch (e) {
      if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002') return null;
      throw e;
    }
  }

  /** Processes due inbox rows (SKIP LOCKED, so several servers never handle one twice). */
  async processDue(limit = 20): Promise<{ done: number; failed: number }> {
    const out = { done: 0, failed: 0 };
    for (let i = 0; i < limit; i++) {
      const r = await this.processNext();
      if (r === null) break;
      out[r]++;
    }
    await this.prisma.abdmInboundMessage.deleteMany({ where: { status: { in: ['DONE', 'FAILED'] }, receivedAt: { lt: new Date(Date.now() - 3 * 86_400_000) } } });
    await this.prisma.abdmLinkRequest.updateMany({ where: { status: 'PENDING', expiresAt: { lt: new Date() } }, data: { status: 'EXPIRED' } });
    return out;
  }

  /** Processes one specific row now (called right after the 202). */
  async processNow(id: string): Promise<void> {
    await this.processNext(id).catch((e: unknown) => this.logger.warn(`ABDM inbox ${id}: ${(e as Error).message}`));
  }

  private async processNext(onlyId?: string): Promise<'done' | 'failed' | null> {
    return this.prisma.$transaction(async (tx) => {
      const rows = onlyId
        ? await tx.$queryRaw<Array<{ id: string }>>`SELECT id FROM abdm_inbound_messages WHERE id = ${onlyId}::uuid AND status = 'PENDING' FOR UPDATE SKIP LOCKED`
        : await tx.$queryRaw<Array<{ id: string }>>`SELECT id FROM abdm_inbound_messages WHERE status = 'PENDING' AND ("attempts" = 0 OR "receivedAt" < now() - (interval '30 seconds' * "attempts")) ORDER BY "receivedAt" FOR UPDATE SKIP LOCKED LIMIT 1`;
      const row = rows[0] && (await tx.abdmInboundMessage.findUniqueOrThrow({ where: { id: rows[0].id } }));
      if (!row) return null;
      try {
        await this.handle(row.kind as InboundKind, row.requestId, row.hipId ?? undefined, row.body);
        await tx.abdmInboundMessage.update({ where: { id: row.id }, data: { status: 'DONE', processedAt: new Date(), attempts: { increment: 1 }, body: {} } });
        return 'done';
      } catch (e) {
        const attempts = row.attempts + 1;
        const final = attempts >= MAX_ATTEMPTS || e instanceof AppException;
        await tx.abdmInboundMessage.update({ where: { id: row.id }, data: { status: final ? 'FAILED' : 'PENDING', attempts, lastError: (e as Error).message.slice(0, 500), ...(final ? { body: {}, processedAt: new Date() } : {}) } });
        this.logger.warn(`ABDM ${row.kind} ${row.requestId} failed (attempt ${attempts}): ${(e as Error).message}`);
        return 'failed';
      }
    }, { timeout: 60_000 });
  }

  private async handle(kind: InboundKind, requestId: string, hipId: string | undefined, body: unknown): Promise<void> {
    switch (kind) {
      case 'discover': return this.discover(requestId, hipId, discoverSchema.parse(body));
      case 'linkInit': return this.linkInit(requestId, hipId, linkInitSchema.parse(body));
      case 'linkConfirm': return this.linkConfirm(requestId, hipId, linkConfirmSchema.parse(body));
      case 'consentNotify': return this.consentNotify(requestId, hipId, consentNotifySchema.parse(body));
      case 'healthInformationRequest': return this.healthInformationRequest(requestId, hipId, hiRequestSchema.parse(body));
      case 'onGenerateToken': return this.onGenerateToken(onGenerateTokenSchema.parse(body));
      case 'onAddCareContext': return this.onAddCareContext(onAddCareContextSchema.parse(body));
    }
  }

  private async hospital(hipId: string | undefined): Promise<Hospital> {
    const h = hipId ? await this.prisma.hospital.findUnique({ where: { abdmHipId: hipId }, select: { id: true, organizationId: true, name: true, abdmHipId: true, status: true } }) : null;
    if (!h || h.status !== 'ACTIVE' || !h.abdmHipId) throw new AppException(HttpStatus.NOT_FOUND, 'ABDM_UNKNOWN_HIP', `No active hospital is registered with HIP id ${hipId ?? '(none)'}`);
    return { id: h.id, organizationId: h.organizationId, name: h.name, abdmHipId: h.abdmHipId };
  }

  private reply(path: string, hipId: string, body: unknown) {
    return this.gateway.post(path, body, { 'X-HIP-ID': hipId });
  }

  // ───────────────────────── Records available as care contexts ─────────────────────────

  /** The patient's visits here whose released records hold at least one hiType. */
  private async careVisits(patientId: string, hospitalId: string, visitNumbers?: string[]): Promise<CareVisit[]> {
    const visits = await this.prisma.visit.findMany({
      where: { patientId, hospitalId, ...(visitNumbers ? { visitNumber: { in: visitNumbers } } : { status: { not: 'CANCELLED' } }) },
      select: { id: true, visitNumber: true, checkedInAt: true, department: { select: { name: true } } },
      orderBy: { checkedInAt: 'desc' },
      take: MAX_CARE_CONTEXTS,
    });
    const out: CareVisit[] = [];
    for (const v of visits) {
      const input = await this.interop.records(patientId, { hospitalId, patientView: true, visitId: v.id });
      const hiTypes = hiTypesOf(input, v.id);
      if (hiTypes.length) out.push({ id: v.id, visitNumber: v.visitNumber, display: `${v.department.name} visit, ${v.checkedInAt.toISOString().slice(0, 10)}`, checkedInAt: v.checkedInAt, hiTypes, input });
    }
    return out;
  }

  /** Groups care contexts by hiType, the way the on-discover / on-confirm / add-care-context bodies carry them. */
  private grouped(patient: { globalPatientId: string; fullName: string }, visits: CareVisit[]) {
    return HI_TYPES.flatMap((hiType) => {
      const cc = visits.filter((v) => v.hiTypes.includes(hiType)).map((v) => ({ referenceNumber: v.visitNumber, display: v.display }));
      return cc.length ? [{ referenceNumber: patient.globalPatientId, display: patient.fullName, careContexts: cc, hiType, count: cc.length }] : [];
    });
  }

  // ───────────────────────── Discovery (patient-initiated) ─────────────────────────

  /**
   * Finds the patient conservatively: an ABHA address/number recorded here, or a verified mobile on
   * file together with the same name, gender and year of birth. Never on name alone; an ambiguous
   * match is "not found".
   */
  private async findPatient(p: DiscoverMsg['patient']): Promise<{ patient: { id: string; globalPatientId: string; fullName: string } | null; matchedBy: string[] }> {
    const yob = p.yearOfBirth !== undefined ? Number(p.yearOfBirth) : undefined;
    const fits = (c: { gender: string | null; dateOfBirth: Date }) =>
      (!p.gender || !c.gender || genderCode(c.gender) === p.gender.toUpperCase()) && (yob === undefined || c.dateOfBirth.getUTCFullYear() === yob);
    const select = { id: true, globalPatientId: true, fullName: true, gender: true, dateOfBirth: true, status: true } as const;

    const abhaNumber = p.verifiedIdentifiers.find((i) => i.type.toUpperCase() === 'ABHA_NUMBER')?.value;
    const ids = [
      ...(p.id ? [{ type: 'ABHA_ADDRESS' as const, value: p.id.toLowerCase() }] : []),
      ...(abhaNumber ? [{ type: 'ABHA_NUMBER' as const, value: digits(abhaNumber) }] : []),
    ];
    if (ids.length) {
      const hits = await this.prisma.patientIdentifier.findMany({ where: { OR: ids }, select: { type: true, patient: { select } } });
      const people = [...new Map(hits.map((h) => [h.patient.id, h.patient])).values()].filter((x) => x.status === 'ACTIVE');
      if (people.length === 1 && fits(people[0]!)) return { patient: people[0]!, matchedBy: [...new Set(hits.map((h) => h.type))] };
      if (people.length > 0) return { patient: null, matchedBy: [] };
    }

    const mobile = p.verifiedIdentifiers.find((i) => i.type.toUpperCase() === 'MOBILE')?.value;
    const phone = mobile ? `+91${digits(mobile).slice(-10)}` : undefined;
    if (!phone || !p.name || !p.gender || yob === undefined) return { patient: null, matchedBy: [] };
    const contacts = await this.prisma.patientContact.findMany({ where: { type: 'PHONE', normalizedValue: phone }, select: { patient: { select } }, take: 20 });
    const people = [...new Map(contacts.map((c) => [c.patient.id, c.patient])).values()].filter((x) => x.status === 'ACTIVE' && fits(x) && normName(x.fullName) === normName(p.name!));
    return people.length === 1 ? { patient: people[0]!, matchedBy: ['MOBILE'] } : { patient: null, matchedBy: [] };
  }

  private async discover(requestId: string, headerHip: string | undefined, m: DiscoverMsg) {
    const h = await this.hospital(headerHip ?? m.hipId);
    const response = { requestId };
    const { patient, matchedBy } = await this.findPatient(m.patient);
    if (!patient) {
      await this.reply(OUTBOUND.onDiscover, h.abdmHipId, { transactionId: m.transactionId, ...errBody('ABDM-1010', 'No matching patient record found at this hospital'), response });
      return;
    }
    const linked = new Set((await this.prisma.abdmCareContext.findMany({ where: { patientId: patient.id, hospitalId: h.id, state: 'LINKED' }, select: { referenceNumber: true } })).map((c) => c.referenceNumber));
    const visits = (await this.careVisits(patient.id, h.id)).filter((v) => !linked.has(v.visitNumber));
    if (!visits.length) {
      await this.reply(OUTBOUND.onDiscover, h.abdmHipId, { transactionId: m.transactionId, ...errBody('ABDM-1011', 'No records left to link for this patient'), response });
      return;
    }
    await this.reply(OUTBOUND.onDiscover, h.abdmHipId, { transactionId: m.transactionId, patient: this.grouped(patient, visits), matchedBy, response });
    await this.audit.record({ actorType: 'SYSTEM', action: 'abdm.care_contexts.discovered', entityType: 'Patient', entityId: patient.id, hospitalId: h.id, organizationId: h.organizationId, metadata: { matchedBy, careContexts: visits.length, transactionId: m.transactionId } });
  }

  // ───────────────────────── Linking with an OTP ─────────────────────────

  private async linkInit(requestId: string, headerHip: string | undefined, m: LinkInitMsg) {
    const h = await this.hospital(headerHip);
    const response = { requestId };
    const fail = (code: string, message: string) => this.reply(OUTBOUND.onLinkInit, h.abdmHipId, { transactionId: m.transactionId, ...errBody(code, message), response });
    const refs = [...new Set(m.patient.map((p) => p.referenceNumber))];
    const patient = refs.length === 1 ? await this.prisma.patient.findUnique({ where: { globalPatientId: refs[0]! }, select: { id: true, status: true, contacts: { where: { type: 'PHONE' }, select: { normalizedValue: true, isPrimary: true } } } }) : null;
    if (!patient || patient.status !== 'ACTIVE') return void (await fail('ABDM-1012', 'Unknown patient reference'));
    const wanted = [...new Set(m.patient.flatMap((p) => p.careContexts.map((c) => c.referenceNumber)))];
    const visits = await this.careVisits(patient.id, h.id, wanted);
    const already = await this.prisma.abdmCareContext.count({ where: { hospitalId: h.id, referenceNumber: { in: wanted }, state: 'LINKED' } });
    if (visits.length !== wanted.length || already > 0) return void (await fail('ABDM-1013', 'One or more records are not available to link'));
    const phone = patient.contacts.sort((a, b) => Number(b.isPrimary) - Number(a.isPrimary))[0]?.normalizedValue;
    if (!phone) return void (await fail('ABDM-1014', 'No phone number on file to send the code to; ask the hospital to link these records'));

    const otp = String(randomInt(0, 1_000_000)).padStart(6, '0');
    const linkRefNumber = randomUUID();
    const expiresAt = new Date(Date.now() + OTP_TTL_MS);
    const sent = this.config.ABDM_OTP_SMS_TEMPLATE_ID
      ? await this.sms.send({ to: phone, text: `${otp} is your code to link your ${h.name} records to your ABHA. It expires in 10 minutes. Do not share it.`, template: { id: this.config.ABDM_OTP_SMS_TEMPLATE_ID, params: [otp] }, idempotencyKey: `abdm-otp:${linkRefNumber}` })
      : { status: 'NOT_CONFIGURED' as const };
    if (sent.status !== 'SENT') return void (await fail('ABDM-1015', 'The hospital could not send the code right now'));
    await this.prisma.abdmLinkRequest.create({ data: { hospitalId: h.id, patientId: patient.id, transactionId: m.transactionId, linkRefNumber, abhaAddress: m.abhaAddress.toLowerCase(), careContexts: wanted, otpHash: await this.crypto.hashPassword(otp), expiresAt } });
    await this.reply(OUTBOUND.onLinkInit, h.abdmHipId, {
      transactionId: m.transactionId,
      link: { referenceNumber: linkRefNumber, authenticationType: 'DIRECT', meta: { communicationMedium: 'MOBILE', communicationHint: maskPhone(phone), communicationExpiry: expiresAt.toISOString() } },
      response,
    });
  }

  private async linkConfirm(requestId: string, headerHip: string | undefined, m: LinkConfirmMsg) {
    const h = await this.hospital(headerHip);
    const response = { requestId };
    const fail = (code: string, message: string) => this.reply(OUTBOUND.onLinkConfirm, h.abdmHipId, { ...errBody(code, message), response });
    const req = await this.prisma.abdmLinkRequest.findUnique({ where: { linkRefNumber: m.confirmation.linkRefNumber }, include: { patient: { select: { id: true, globalPatientId: true, fullName: true } } } });
    if (!req || req.hospitalId !== h.id || req.status !== 'PENDING') return void (await fail('ABDM-1016', 'This link request is not active'));
    if (req.expiresAt < new Date()) {
      await this.prisma.abdmLinkRequest.update({ where: { id: req.id }, data: { status: 'EXPIRED' } });
      return void (await fail('ABDM-1017', 'The code has expired; start again'));
    }
    // Count the attempt before checking, so parallel guesses cannot exceed the limit.
    const counted = await this.prisma.abdmLinkRequest.updateMany({ where: { id: req.id, status: 'PENDING', attempts: { lt: OTP_MAX_ATTEMPTS } }, data: { attempts: { increment: 1 } } });
    if (counted.count === 0 || !(await this.crypto.verifyPassword(req.otpHash, m.confirmation.token))) {
      const left = OTP_MAX_ATTEMPTS - req.attempts - 1;
      if (left <= 0) await this.prisma.abdmLinkRequest.update({ where: { id: req.id }, data: { status: 'FAILED' } });
      return void (await fail('ABDM-1018', left > 0 ? 'The code is not correct' : 'Too many wrong codes; start again'));
    }
    const visits = await this.careVisits(req.patientId, h.id, req.careContexts);
    try {
      await this.prisma.$transaction(async (tx) => {
        await tx.abdmLinkRequest.update({ where: { id: req.id }, data: { status: 'CONFIRMED' } });
        const other = await tx.patientIdentifier.findUnique({ where: { type_value: { type: 'ABHA_ADDRESS', value: req.abhaAddress } }, select: { patientId: true } });
        if (other && other.patientId !== req.patientId) throw new AppException(HttpStatus.CONFLICT, 'ABDM_ABHA_IN_USE', 'This ABHA address is recorded for another patient');
        if (!other) await tx.patientIdentifier.create({ data: { patientId: req.patientId, type: 'ABHA_ADDRESS', value: req.abhaAddress, issuer: 'ABDM', verifiedAt: new Date() } });
        else await tx.patientIdentifier.update({ where: { type_value: { type: 'ABHA_ADDRESS', value: req.abhaAddress } }, data: { verifiedAt: new Date() } });
        for (const v of visits) {
          await tx.abdmCareContext.upsert({
            where: { visitId: v.id },
            create: { hospitalId: h.id, patientId: req.patientId, visitId: v.id, referenceNumber: v.visitNumber, display: v.display, hiTypes: v.hiTypes, abhaAddress: req.abhaAddress, linkedVia: 'PATIENT_OTP', state: 'LINKED', linkedAt: new Date() },
            update: { hiTypes: v.hiTypes, abhaAddress: req.abhaAddress, linkedVia: 'PATIENT_OTP', state: 'LINKED', linkedAt: new Date(), error: null },
          });
        }
        await this.audit.record({ actorType: 'PATIENT', action: 'abdm.care_contexts.linked', entityType: 'Patient', entityId: req.patientId, hospitalId: h.id, organizationId: h.organizationId, metadata: { via: 'PATIENT_OTP', careContexts: visits.map((v) => v.visitNumber) } }, tx);
      });
    } catch (e) {
      if (e instanceof AppException) return void (await fail('ABDM-1019', e.message));
      throw e;
    }
    await this.reply(OUTBOUND.onLinkConfirm, h.abdmHipId, { patient: this.grouped(req.patient, visits), response });
  }

  // ───────────────────────── Linking by staff (HIP-initiated) ─────────────────────────

  /** Staff link one visit to the ABHA address recorded for the patient. Answers once the request is sent. */
  async linkVisit(hospitalId: string, visitId: string, actor: { userId: string; organizationId: string }) {
    if (!this.connected) throw new AppException(HttpStatus.SERVICE_UNAVAILABLE, 'ABDM_NOT_CONNECTED', 'ABDM is not connected for this deployment');
    const h = await this.prisma.hospital.findUnique({ where: { id: hospitalId }, select: { abdmHipId: true } });
    if (!h?.abdmHipId) throw new AppException(HttpStatus.CONFLICT, 'ABDM_NO_HIP_ID', 'This hospital is not registered with ABDM yet');
    const visit = await this.prisma.visit.findFirst({ where: { id: visitId, hospitalId }, select: { id: true, patientId: true, patient: { select: { fullName: true, gender: true, dateOfBirth: true, identifiers: { where: { type: { in: ['ABHA_ADDRESS', 'ABHA_NUMBER'] } }, select: { type: true, value: true } } } } } });
    if (!visit) throw Errors.notFound('Visit');
    const abhaAddress = visit.patient.identifiers.find((i) => i.type === 'ABHA_ADDRESS')?.value;
    if (!abhaAddress) throw new AppException(HttpStatus.CONFLICT, 'ABDM_NO_ABHA', 'Record the patient\'s ABHA address first');
    const [cv] = await this.careVisits(visit.patientId, hospitalId, [(await this.prisma.visit.findUniqueOrThrow({ where: { id: visitId }, select: { visitNumber: true } })).visitNumber]);
    if (!cv) throw new AppException(HttpStatus.CONFLICT, 'ABDM_NOTHING_TO_SHARE', 'This visit has no released records to link yet');
    const existing = await this.prisma.abdmCareContext.findUnique({ where: { visitId }, select: { state: true } });
    if (existing?.state === 'LINKED') throw new AppException(HttpStatus.CONFLICT, 'ABDM_ALREADY_LINKED', 'This visit is already linked to ABHA');
    await this.prisma.abdmCareContext.upsert({
      where: { visitId },
      create: { hospitalId, patientId: visit.patientId, visitId, referenceNumber: cv.visitNumber, display: cv.display, hiTypes: cv.hiTypes, abhaAddress, linkedVia: 'HIP_INITIATED', state: 'PENDING' },
      update: { hiTypes: cv.hiTypes, abhaAddress, linkedVia: 'HIP_INITIATED', state: 'PENDING', error: null, requestId: null },
    });
    const tokenRow = await this.prisma.abdmLinkToken.findUnique({ where: { hipId_abhaAddress: { hipId: h.abdmHipId, abhaAddress } } });
    if (tokenRow?.token && tokenRow.expiresAt && tokenRow.expiresAt > new Date(Date.now() + 60_000)) {
      await this.sendCareContexts(h.abdmHipId, abhaAddress, this.crypto.decryptField(tokenRow.token), [visitId]);
    } else {
      const p = visit.patient;
      const requestId = await this.gateway.post(OUTBOUND.generateLinkToken, { abhaAddress, name: p.fullName, gender: genderCode(p.gender), yearOfBirth: p.dateOfBirth.getUTCFullYear() }, { 'X-HIP-ID': h.abdmHipId });
      await this.prisma.abdmLinkToken.upsert({
        where: { hipId_abhaAddress: { hipId: h.abdmHipId, abhaAddress } },
        create: { hipId: h.abdmHipId, abhaAddress, requestId, pendingVisitIds: [visitId] },
        update: { requestId, token: null, expiresAt: null, error: null, pendingVisitIds: { push: visitId } },
      });
    }
    await this.audit.record({ actorType: 'USER', actorUserId: actor.userId, action: 'abdm.care_context.link_requested', entityType: 'Visit', entityId: visitId, hospitalId, organizationId: actor.organizationId, metadata: { hiTypes: cv.hiTypes } });
    return { visitId, state: 'PENDING' as const };
  }

  private async sendCareContexts(hipId: string, abhaAddress: string, linkToken: string, visitIds: string[]) {
    const rows = await this.prisma.abdmCareContext.findMany({ where: { visitId: { in: visitIds }, state: 'PENDING' }, include: { patient: { select: { id: true, globalPatientId: true, fullName: true } } } });
    if (!rows.length) return;
    const patient = rows[0]!.patient;
    const visits = rows.filter((r) => r.patientId === patient.id).map((r) => ({ id: r.visitId, visitNumber: r.referenceNumber, display: r.display, hiTypes: r.hiTypes as HiType[] })) as CareVisit[];
    const abhaNumber = unverifiedClaims(linkToken).abhaNumber;
    const requestId = await this.gateway.post(OUTBOUND.addCareContexts, { ...(typeof abhaNumber === 'string' ? { abhaNumber } : {}), abhaAddress, patient: this.grouped(patient, visits) }, { 'X-HIP-ID': hipId, 'X-LINK-TOKEN': linkToken });
    await this.prisma.abdmCareContext.updateMany({ where: { id: { in: rows.map((r) => r.id) } }, data: { requestId } });
  }

  private async onGenerateToken(m: ReturnType<typeof onGenerateTokenSchema.parse>) {
    const requestId = m.response?.requestId;
    const row = requestId ? await this.prisma.abdmLinkToken.findUnique({ where: { requestId } }) : null;
    if (!row) throw new AppException(HttpStatus.NOT_FOUND, 'ABDM_UNKNOWN_REQUEST', 'No pending link-token request matches this callback');
    if (m.error || !m.linkToken) {
      const message = m.error?.message ?? 'ABDM did not issue a link token';
      await this.prisma.abdmLinkToken.update({ where: { id: row.id }, data: { requestId: null, error: message.slice(0, 300), pendingVisitIds: [] } });
      await this.prisma.abdmCareContext.updateMany({ where: { visitId: { in: row.pendingVisitIds }, state: 'PENDING' }, data: { state: 'FAILED', error: message.slice(0, 300) } });
      return;
    }
    const exp = unverifiedClaims(m.linkToken).exp;
    const expiresAt = typeof exp === 'number' ? new Date(exp * 1000) : new Date(Date.now() + 30 * 86_400_000);
    await this.prisma.abdmLinkToken.update({ where: { id: row.id }, data: { token: this.crypto.encryptField(m.linkToken), expiresAt, requestId: null, error: null, pendingVisitIds: [] } });
    await this.sendCareContexts(row.hipId, row.abhaAddress, m.linkToken, row.pendingVisitIds);
  }

  private async onAddCareContext(m: ReturnType<typeof onAddCareContextSchema.parse>) {
    const requestId = m.response?.requestId;
    const rows = requestId ? await this.prisma.abdmCareContext.findMany({ where: { requestId, state: 'PENDING' }, select: { id: true, hospitalId: true, patientId: true, referenceNumber: true, hospital: { select: { organizationId: true } } } }) : [];
    if (!rows.length) throw new AppException(HttpStatus.NOT_FOUND, 'ABDM_UNKNOWN_REQUEST', 'No pending care-context link matches this callback');
    if (m.error) {
      await this.prisma.abdmCareContext.updateMany({ where: { id: { in: rows.map((r) => r.id) } }, data: { state: 'FAILED', error: (m.error.message ?? 'ABDM refused the link').slice(0, 300) } });
      return;
    }
    await this.prisma.$transaction(async (tx) => {
      await tx.abdmCareContext.updateMany({ where: { id: { in: rows.map((r) => r.id) } }, data: { state: 'LINKED', linkedAt: new Date(), error: null } });
      await this.audit.record({ actorType: 'SYSTEM', action: 'abdm.care_contexts.linked', entityType: 'Patient', entityId: rows[0]!.patientId, hospitalId: rows[0]!.hospitalId, organizationId: rows[0]!.hospital.organizationId, metadata: { via: 'HIP_INITIATED', careContexts: rows.map((r) => r.referenceNumber) } }, tx);
    });
  }

  // ───────────────────────── Consent ─────────────────────────

  private async consentNotify(requestId: string, headerHip: string | undefined, m: ConsentNotifyMsg) {
    const n = m.notification;
    const d = n.consentDetail;
    const h = await this.hospital(headerHip ?? d?.hip.id);
    const ack = (status: string) => this.reply(OUTBOUND.onConsentNotify, h.abdmHipId, { acknowledgement: [{ status, consentId: n.consentId }], response: { requestId } });

    if (n.status !== 'GRANTED') {
      const r = await this.prisma.abdmConsent.updateMany({ where: { consentId: n.consentId, hospitalId: h.id }, data: { status: n.status } });
      if (r.count) await this.audit.record({ actorType: 'SYSTEM', action: `abdm.consent.${n.status.toLowerCase()}`, entityType: 'AbdmConsent', entityId: n.consentId, hospitalId: h.id, organizationId: h.organizationId });
      await ack('OK');
      return;
    }
    if (!d || d.hip.id !== h.abdmHipId) return void (await ack('ERRORED'));
    const refs = [...new Set(d.careContexts.map((c) => c.patientReference))];
    const patient = refs.length === 1 ? await this.prisma.patient.findUnique({ where: { globalPatientId: refs[0]! }, select: { id: true, identifiers: { where: { type: 'ABHA_ADDRESS' }, select: { value: true } } } }) : null;
    const ccRefs = [...new Set(d.careContexts.map((c) => c.careContextReference))];
    const linked = patient ? await this.prisma.abdmCareContext.count({ where: { hospitalId: h.id, patientId: patient.id, referenceNumber: { in: ccRefs }, state: 'LINKED' } }) : 0;
    const from = new Date(d.permission.dateRange.from);
    const to = new Date(d.permission.dateRange.to);
    const eraseAt = new Date(d.permission.dataEraseAt);
    // Only consents that name this patient's ABHA, care contexts linked here, and a sane date range are accepted.
    if (!patient || !patient.identifiers.some((i) => i.value === d.patient.id.toLowerCase()) || linked !== ccRefs.length || [from, to, eraseAt].some((x) => Number.isNaN(x.getTime())) || from > to) {
      await ack('ERRORED');
      return;
    }
    const data = { hospitalId: h.id, patientId: patient.id, status: 'GRANTED' as const, hiTypes: d.hiTypes.filter((t): t is HiType => (HI_TYPES as readonly string[]).includes(t)), careContexts: ccRefs, accessMode: d.permission.accessMode, dateFrom: from, dateTo: to, dataEraseAt: eraseAt, hiuId: d.hiu?.id ?? null, purposeCode: d.purpose?.code ?? null };
    await this.prisma.$transaction(async (tx) => {
      await tx.abdmConsent.upsert({ where: { consentId: n.consentId }, create: { consentId: n.consentId, ...data }, update: data });
      await this.audit.record({ actorType: 'SYSTEM', action: 'abdm.consent.granted', entityType: 'AbdmConsent', entityId: n.consentId, hospitalId: h.id, organizationId: h.organizationId, metadata: { patientId: patient.id, hiu: data.hiuId, hiTypes: data.hiTypes, careContexts: ccRefs.length, purpose: data.purposeCode } }, tx);
    });
    await ack('OK');
  }

  // ───────────────────────── Health information transfer ─────────────────────────

  private async checkPushUrl(raw: string): Promise<URL> {
    const u = new URL(raw);
    if (this.config.ABDM_ALLOW_INSECURE_PUSH) return u;
    if (u.protocol !== 'https:') throw new Error('dataPushUrl must be https');
    const host = u.hostname.replace(/^\[|\]$/g, '');
    const addrs = isIP(host) ? [host] : (await lookup(host, { all: true })).map((a) => a.address);
    if (!addrs.length || addrs.some(privateAddress)) throw new Error('dataPushUrl points to a private address');
    return u;
  }

  private async healthInformationRequest(requestId: string, headerHip: string | undefined, m: HiRequestMsg) {
    const h = await this.hospital(headerHip);
    const q = m.hiRequest;
    const response = { requestId };
    const consent = await this.prisma.abdmConsent.findUnique({ where: { consentId: q.consent.id } });
    const from = new Date(q.dateRange.from);
    const to = new Date(q.dateRange.to);
    const keyExpiry = q.keyMaterial.dhPublicKey.expiry ? new Date(q.keyMaterial.dhPublicKey.expiry) : undefined;

    let problem: string | null = null;
    let pushUrl: URL | null = null;
    if (!consent || consent.hospitalId !== h.id) problem = 'Unknown consent';
    else if (consent.status !== 'GRANTED') problem = `Consent is ${consent.status.toLowerCase()}`;
    else if (consent.dataEraseAt < new Date()) problem = 'Consent has lapsed';
    else if (Number.isNaN(from.getTime()) || Number.isNaN(to.getTime()) || from > to || from < consent.dateFrom || to > consent.dateTo) problem = 'Requested dates are outside the consent';
    else if (q.keyMaterial.cryptoAlg.toUpperCase() !== 'ECDH' || q.keyMaterial.curve.toLowerCase() !== 'curve25519') problem = 'Unsupported key material';
    else if (keyExpiry && !Number.isNaN(keyExpiry.getTime()) && keyExpiry < new Date()) problem = 'The HIU key has expired';
    else {
      try {
        parsePublicKey(q.keyMaterial.dhPublicKey.keyValue);
        pushUrl = await this.checkPushUrl(q.dataPushUrl);
      } catch (e) {
        problem = (e as Error).message;
      }
    }
    if (problem || !consent || !pushUrl) {
      if (consent && consent.hospitalId === h.id) {
        await this.prisma.abdmTransfer.upsert({ where: { transactionId: m.transactionId }, create: { transactionId: m.transactionId, hospitalId: h.id, consentRowId: consent.id, status: 'REJECTED', dateFrom: consent.dateFrom, dateTo: consent.dateTo, pushHost: '-', error: problem }, update: {} });
      }
      await this.reply(OUTBOUND.onHealthInformationRequest, h.abdmHipId, { hiRequest: { transactionId: m.transactionId, sessionStatus: 'ERRORED' }, ...errBody('ABDM-1020', problem ?? 'Request refused'), response });
      return;
    }
    const existing = await this.prisma.abdmTransfer.findUnique({ where: { transactionId: m.transactionId } });
    if (existing && existing.status !== 'ACKNOWLEDGED') return; // already handled (a repeated request)
    if (!existing) await this.prisma.abdmTransfer.create({ data: { transactionId: m.transactionId, hospitalId: h.id, consentRowId: consent.id, status: 'ACKNOWLEDGED', dateFrom: from, dateTo: to, pushHost: pushUrl.host } });
    await this.reply(OUTBOUND.onHealthInformationRequest, h.abdmHipId, { hiRequest: { transactionId: m.transactionId, sessionStatus: 'ACKNOWLEDGED' }, response });
    await this.transfer(h, consent, m, pushUrl, from, to);
  }

  private async transfer(h: Hospital, consent: { id: string; consentId: string; patientId: string; hiTypes: string[]; careContexts: string[]; hiuId: string | null }, m: HiRequestMsg, pushUrl: URL, from: Date, to: Date) {
    const statusResponses: Array<{ careContextReference: string; hiStatus: 'DELIVERED' | 'ERRORED'; description: string }> = [];
    const entries: Array<{ content: string; media: string; checksum: string; careContextReference: string }> = [];
    const keys = generateSenderKeys();
    const receiver = { keyValue: m.hiRequest.keyMaterial.dhPublicKey.keyValue, nonce: m.hiRequest.keyMaterial.nonce };
    // Only care contexts still linked, of this patient, at this hospital, inside the requested dates.
    const linked = await this.prisma.abdmCareContext.findMany({ where: { hospitalId: h.id, patientId: consent.patientId, referenceNumber: { in: consent.careContexts }, state: 'LINKED' }, select: { visitId: true, referenceNumber: true } });
    const byRef = new Map(linked.map((c) => [c.referenceNumber, c.visitId]));
    for (const ref of consent.careContexts) {
      const visitId = byRef.get(ref);
      if (!visitId) {
        statusResponses.push({ careContextReference: ref, hiStatus: 'ERRORED', description: 'No longer linked' });
        continue;
      }
      const input = await this.interop.records(consent.patientId, { hospitalId: h.id, patientView: true, visitId });
      const visit = input.visits[0];
      if (!visit || visit.checkedInAt < from || visit.checkedInAt > to) {
        statusResponses.push({ careContextReference: ref, hiStatus: 'DELIVERED', description: 'Outside the requested dates; nothing sent' });
        continue;
      }
      const types = hiTypesOf(input, visitId).filter((t) => consent.hiTypes.includes(t));
      for (const t of types) {
        const plain = JSON.stringify(documentFor(input, visitId, t));
        entries.push({ content: encryptForHiu(plain, keys, receiver), media: 'application/fhir+json', checksum: createHash('md5').update(plain).digest('hex'), careContextReference: ref });
      }
      statusResponses.push({ careContextReference: ref, hiStatus: 'DELIVERED', description: types.length ? `${types.length} record(s)` : 'No records of the consented types' });
    }

    const keyMaterial = { cryptoAlg: 'ECDH', curve: 'Curve25519', dhPublicKey: { expiry: new Date(Date.now() + 3600_000).toISOString(), parameters: KEY_PARAMETERS, keyValue: keys.publicKeyX509 }, nonce: keys.nonce };
    let ok = false;
    let error: string | null = null;
    try {
      const res = await fetch(pushUrl, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ pageNumber: 0, pageCount: 1, transactionId: m.transactionId, entries, keyMaterial }), redirect: 'error', signal: AbortSignal.timeout(30_000) });
      ok = res.ok;
      if (!ok) error = `HIU answered ${res.status}`;
    } catch (e) {
      error = `Could not reach the HIU: ${(e as Error).message}`.slice(0, 300);
    }
    if (!ok) for (const s of statusResponses) if (s.hiStatus === 'DELIVERED') Object.assign(s, { hiStatus: 'ERRORED', description: error ?? 'Not delivered' });

    await this.prisma.$transaction(async (tx) => {
      await tx.abdmTransfer.update({ where: { transactionId: m.transactionId }, data: { status: ok ? 'TRANSFERRED' : 'FAILED', entries: ok ? entries.length : 0, error, completedAt: new Date() } });
      await this.audit.record({ actorType: 'SYSTEM', action: ok ? 'abdm.health_information.shared' : 'abdm.health_information.failed', entityType: 'AbdmConsent', entityId: consent.consentId, hospitalId: h.id, organizationId: h.organizationId, outcome: ok ? 'SUCCESS' : 'FAILURE', metadata: { patientId: consent.patientId, hiu: consent.hiuId, transactionId: m.transactionId, entries: entries.length, pushHost: pushUrl.host } }, tx);
    });
    await this.gateway.post(OUTBOUND.healthInformationNotify, {
      notification: {
        consentId: consent.consentId,
        transactionId: m.transactionId,
        doneAt: new Date().toISOString(),
        notifier: { type: 'HIP', id: h.abdmHipId },
        statusNotification: { sessionStatus: ok ? 'TRANSFERRED' : 'FAILED', hipId: h.abdmHipId, statusResponses },
      },
    }, { 'X-HIP-ID': h.abdmHipId }).catch((e: unknown) => this.logger.warn(`ABDM notify for ${m.transactionId} failed: ${(e as Error).message}`));
  }

  // ───────────────────────── Staff and platform views ─────────────────────────

  async recordAbha(hospitalId: string, patientId: string, input: { abhaAddress?: string; abhaNumber?: string }, actor: { userId: string; organizationId: string }) {
    const p = await this.prisma.patient.findFirst({ where: { id: patientId, status: 'ACTIVE', visits: { some: { hospitalId } } }, select: { id: true } });
    if (!p) throw Errors.notFound('Patient');
    const items = [
      ...(input.abhaAddress ? [{ type: 'ABHA_ADDRESS' as const, value: input.abhaAddress.toLowerCase() }] : []),
      ...(input.abhaNumber ? [{ type: 'ABHA_NUMBER' as const, value: digits(input.abhaNumber) }] : []),
    ];
    await this.prisma.$transaction(async (tx) => {
      for (const it of items) {
        const holder = await tx.patientIdentifier.findUnique({ where: { type_value: it }, select: { patientId: true } });
        if (holder && holder.patientId !== patientId) throw new AppException(HttpStatus.CONFLICT, 'ABDM_ABHA_IN_USE', `This ${it.type === 'ABHA_ADDRESS' ? 'ABHA address' : 'ABHA number'} is recorded for another patient`);
        if (holder) continue;
        // One ABHA of each kind per patient: replace an earlier (unverified) one.
        await tx.patientIdentifier.deleteMany({ where: { patientId, type: it.type, verifiedAt: null } });
        if (await tx.patientIdentifier.count({ where: { patientId, type: it.type } })) throw new AppException(HttpStatus.CONFLICT, 'ABDM_ABHA_VERIFIED', 'A verified ABHA is already on file for this patient');
        await tx.patientIdentifier.create({ data: { patientId, type: it.type, value: it.value, issuer: 'ABDM' } });
      }
      await this.audit.record({ actorType: 'USER', actorUserId: actor.userId, action: 'patient.abha_recorded', entityType: 'Patient', entityId: patientId, hospitalId, organizationId: actor.organizationId, metadata: { fields: items.map((i) => i.type) } }, tx);
    });
    return this.patientSummary(hospitalId, patientId);
  }

  async patientSummary(hospitalId: string, patientId: string) {
    const p = await this.prisma.patient.findFirst({ where: { id: patientId, visits: { some: { hospitalId } } }, select: { identifiers: { where: { type: { in: ['ABHA_ADDRESS', 'ABHA_NUMBER'] } }, select: { type: true, value: true, verifiedAt: true } } } });
    if (!p) throw Errors.notFound('Patient');
    const [careContexts, consents, visits] = await Promise.all([
      this.prisma.abdmCareContext.findMany({ where: { hospitalId, patientId }, select: { visitId: true, referenceNumber: true, display: true, hiTypes: true, state: true, linkedVia: true, linkedAt: true, error: true }, orderBy: { createdAt: 'desc' } }),
      this.prisma.abdmConsent.findMany({ where: { hospitalId, patientId }, select: { consentId: true, status: true, hiTypes: true, hiuId: true, purposeCode: true, dateFrom: true, dateTo: true, dataEraseAt: true, transfers: { select: { status: true, entries: true, createdAt: true, completedAt: true }, orderBy: { createdAt: 'desc' }, take: 5 } }, orderBy: { createdAt: 'desc' } }),
      this.prisma.visit.findMany({ where: { hospitalId, patientId, status: { not: 'CANCELLED' } }, select: { id: true, visitNumber: true, type: true, status: true, checkedInAt: true, department: { select: { name: true } } }, orderBy: { checkedInAt: 'desc' }, take: 20 }),
    ]);
    const masked = (t: string, v: string) => (t === 'ABHA_NUMBER' ? `XX-XXXX-XXXX-${v.slice(-4)}` : v);
    return {
      connected: this.connected,
      abha: p.identifiers.map((i) => ({ type: i.type, value: masked(i.type, i.value), verified: Boolean(i.verifiedAt) })),
      careContexts,
      consents,
      visits: visits.map((v) => ({ visitId: v.id, visitNumber: v.visitNumber, type: v.type, status: v.status, checkedInAt: v.checkedInAt, department: v.department.name })),
    };
  }

  async setHipId(hospitalId: string, hipId: string | null, actor: { userId: string }) {
    const h = await this.prisma.hospital.findUnique({ where: { id: hospitalId }, select: { id: true, organizationId: true } });
    if (!h) throw Errors.notFound('Hospital');
    try {
      await this.prisma.$transaction(async (tx) => {
        await tx.hospital.update({ where: { id: hospitalId }, data: { abdmHipId: hipId } });
        await this.audit.record({ actorType: 'USER', actorUserId: actor.userId, action: 'hospital.abdm_hip_set', entityType: 'Hospital', entityId: hospitalId, hospitalId, organizationId: h.organizationId, metadata: { hipId } }, tx);
      });
    } catch (e) {
      if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002') throw new AppException(HttpStatus.CONFLICT, 'ABDM_HIP_IN_USE', 'Another hospital already uses this HIP id');
      throw e;
    }
    return { hospitalId, abdmHipId: hipId };
  }
}

export { INBOUND };
