import { withReported } from '../clinical/health-profile';
import { randomUUID } from 'node:crypto';
import type { Readable } from 'node:stream';
import { Injectable, Logger } from '@nestjs/common';
import { Prisma, type DocumentKind } from '@lumio/db';
import { BillingService } from '../billing/billing.service';
import { has, requireAny, type ClinicalCtx } from '../clinical/context';
import { CareAccessService } from '../clinical/care-access.service';
import { PRESCRIPTION_INCLUDE, toPrescriptionView } from '../clinical/views';
import { Errors } from '../common/http/app-exception';
import type { ClientInfo } from '../common/http/request-context';
import { PrismaService } from '../common/prisma/prisma.service';
import { InvestigationsService } from '../diagnostics/investigations.service';
import { StorageService } from '../diagnostics/storage.service';
import type { EmailContent, OutboxEvent as NotifiedEvent } from '../notifications/notification.service';
import { renderPdf, type DocSpec } from './pdf';
import { consultationSpec, dischargeSpec, invoiceSpec, labSpec, prescriptionSpec, radiologySpec, receiptSpec, type Ctx } from './specs';

/** Which staff permissions may open each kind of saved document. Clinical kinds also need a care relationship. */
export const KIND_ACCESS: Record<DocumentKind, { perms: Array<Parameters<typeof has>[1]>; clinical: boolean }> = {
  PRESCRIPTION: { perms: ['consultation.read', 'pharmacy.prescription.read'], clinical: true },
  LAB_REPORT: { perms: ['lab.order.read', 'consultation.read'], clinical: true },
  RADIOLOGY_REPORT: { perms: ['radiology.order.read', 'consultation.read'], clinical: true },
  DISCHARGE_SUMMARY: { perms: ['admission.read', 'consultation.read'], clinical: true },
  CONSULTATION_SUMMARY: { perms: ['consultation.read'], clinical: true },
  INVOICE: { perms: ['billing.invoice.read'], clinical: false },
  PAYMENT_RECEIPT: { perms: ['billing.invoice.read'], clinical: false },
};

const SELECT = { id: true, kind: true, sourceId: true, number: true, title: true, version: true, status: true, releasedToPatient: true, fileName: true, sizeBytes: true, sha256: true, generatedAt: true, hospital: { select: { id: true, name: true } } } as const;
type Row = Prisma.DocumentGetPayload<{ select: typeof SELECT }>;
const view = (d: Row) => ({ ...d, generatedAt: d.generatedAt.toISOString() });

interface OutboxEvent {
  id: string;
  eventType: string;
  payload: Prisma.JsonValue;
}

/** Resend accepts 40 MB per email after encoding; mailboxes often accept about 25 MB. */
const EMAIL_ATTACHMENT_BYTES = 15 * 1024 * 1024;

async function readAll(stream: Readable): Promise<Buffer> {
  const chunks: Buffer[] = [];
  for await (const c of stream) chunks.push(c as Buffer);
  return Buffer.concat(chunks);
}

/**
 * Saved PDF copies. When a record is finalized (prescription, released lab or scan report, invoice,
 * payment, discharge summary) the outbox relay calls fromEvent, which renders the patient-facing
 * view to a PDF and stores it privately. A later change saves a new copy and marks the old one
 * superseded; copies are never rewritten. Every download is logged.
 */
@Injectable()
export class DocumentsService {
  private readonly log = new Logger('Documents');

  constructor(
    private readonly prisma: PrismaService,
    private readonly storage: StorageService,
    private readonly investigations: InvestigationsService,
    private readonly billing: BillingService,
    private readonly care: CareAccessService,
  ) {}

  /** Outbox handler. Throws on failure so the event is retried; saving the same state twice is a no-op. */
  async fromEvent(ev: OutboxEvent): Promise<number> {
    const p = (ev.payload ?? {}) as Record<string, string | null | undefined>;
    switch (ev.eventType) {
      case 'prescription.created':
        if (p.supersedesId) await this.setStatus('PRESCRIPTION', p.supersedesId, 'SUPERSEDED');
        return (await this.prescription(p.prescriptionId!)) ? 1 : 0;
      case 'consultation.finalized':
      case 'consultation.amended':
        return (await this.consultation(p.consultationId!)) ? 1 : 0;
      case 'prescription.cancelled':
        return this.setStatus('PRESCRIPTION', p.prescriptionId!, 'CANCELLED');
      case 'lab.report.released':
        return (await this.lab(p.orderId!)) ? 1 : 0;
      case 'radiology.report.verified':
        return (await this.radiology(p.orderId!)) ? 1 : 0;
      case 'billing.invoice.created':
      case 'billing.refund.completed':
        return (await this.invoice(p.invoiceId!)) ? 1 : 0;
      case 'billing.payment.received': {
        const n = (await this.receipt(p.paymentId!)) ? 1 : 0;
        return n + ((await this.invoice(p.invoiceId!)) ? 1 : 0);
      }
      case 'discharge_summary.released':
        return (await this.discharge(p.admissionId!)) ? 1 : 0;
      default:
        return 0;
    }
  }

  // ─────────── Generation ───────────

  async prescription(id: string) {
    const p = await this.prisma.prescription.findFirst({
      where: { id, finalizedAt: { not: null } },
      include: { ...PRESCRIPTION_INCLUDE, patient: { select: { globalPatientId: true, fullName: true, dateOfBirth: true, gender: true, allergies: { where: { status: 'ACTIVE' }, select: { allergen: true } }, healthProfile: { select: { allergies: true } } } }, visit: { select: { visitNumber: true } } },
    });
    if (!p) return null;
    const v = toPrescriptionView(p);
    return this.save({
      kind: 'PRESCRIPTION', sourceId: id, sourceKey: `rx:${id}:v${p.version}`, hospitalId: p.hospitalId, patientId: p.patientId, number: p.prescriptionNumber, title: 'Prescription', releasedToPatient: true,
      build: (c) => prescriptionSpec({ ...v, patient: { ...p.patient, dateOfBirth: p.patient.dateOfBirth.toISOString().slice(0, 10) }, visit: p.visit, allergies: withReported(p.patient.allergies, p.patient.healthProfile?.allergies ?? [], (allergen) => ({ allergen })).map((a) => a.allergen) }, c),
    });
  }

  /** Only when the doctor released the summary to the patient. An amendment makes a new copy. */
  async consultation(id: string) {
    const c = await this.prisma.consultation.findUnique({
      where: { id },
      include: {
        diagnoses: { where: { status: { not: 'ENTERED_IN_ERROR' } }, orderBy: [{ isPrimary: 'desc' }, { createdAt: 'asc' }] },
        patient: { select: { globalPatientId: true, fullName: true, dateOfBirth: true, gender: true } },
        doctor: { select: { user: { select: { fullName: true } } } },
        visit: { select: { visitNumber: true, checkedInAt: true, department: { select: { name: true } }, followUps: { where: { status: { in: ['PLANNED', 'BOOKED'] } }, take: 1, select: { recommendedDate: true } } } },
      },
    });
    if (!c || c.status !== 'FINALIZED' || !c.releasedToPatient) return null;
    return this.save({
      kind: 'CONSULTATION_SUMMARY', sourceId: id, sourceKey: `con:${id}:v${c.version}`, hospitalId: c.hospitalId, patientId: c.patientId, number: c.visit.visitNumber, title: 'Visit summary', releasedToPatient: true,
      build: (x) =>
        consultationSpec(
          {
            visitNumber: c.visit.visitNumber, version: c.version, department: c.visit.department.name, doctor: c.doctor.user.fullName,
            visitedAt: c.visit.checkedInAt.toISOString(), finalizedAt: c.finalizedAt!.toISOString(),
            patient: { ...c.patient, dateOfBirth: c.patient.dateOfBirth.toISOString().slice(0, 10) },
            chiefComplaint: c.chiefComplaint, assessment: c.assessment, plan: c.plan, followUpInstructions: c.followUpInstructions,
            diagnoses: c.diagnoses.map((d) => ({ description: d.description, type: d.type })),
            followUpDate: c.visit.followUps[0]?.recommendedDate.toISOString().slice(0, 10) ?? null,
          },
          x,
        ),
    });
  }

  async lab(orderId: string) {
    const o = await this.prisma.labOrder.findUnique({ where: { id: orderId }, select: { hospitalId: true, patientId: true } });
    if (!o) return null;
    const r = await this.investigations.portalLabReport(o.patientId, orderId);
    if (!r.tests.some((t) => t.ready)) return null;
    return this.save({
      kind: 'LAB_REPORT', sourceId: orderId, sourceKey: `lab:${orderId}:${r.tests.map((t) => t.version ?? 0).join('.')}`, hospitalId: o.hospitalId, patientId: o.patientId, number: r.reportNumber, title: 'Laboratory report', releasedToPatient: true,
      build: (c) => labSpec(r, c),
    });
  }

  async radiology(orderId: string) {
    const o = await this.prisma.radiologyOrder.findUnique({ where: { id: orderId }, select: { hospitalId: true, patientId: true, releasedVersion: true } });
    if (!o || o.releasedVersion === null) return null;
    const r = await this.investigations.portalRadiologyReport(o.patientId, orderId);
    return this.save({
      kind: 'RADIOLOGY_REPORT', sourceId: orderId, sourceKey: `rad:${orderId}:v${r.report.version}`, hospitalId: o.hospitalId, patientId: o.patientId, number: r.reportNumber ?? r.orderNumber, title: 'Radiology report', releasedToPatient: true,
      build: (c) => radiologySpec(r, c),
    });
  }

  async invoice(invoiceId: string) {
    const i = await this.prisma.invoice.findUnique({ where: { id: invoiceId }, select: { hospitalId: true, patientId: true, status: true } });
    if (!i || i.status === 'DRAFT') return null;
    const v = await this.billing.portalInvoice(i.patientId, invoiceId);
    return this.save({
      kind: 'INVOICE', sourceId: invoiceId, sourceKey: `inv:${invoiceId}:${v.status}:${v.amountPaid}:${v.amountRefunded}`, hospitalId: i.hospitalId, patientId: i.patientId, number: v.invoiceNumber, title: 'Invoice', releasedToPatient: true,
      build: (c) => invoiceSpec(v, c),
    });
  }

  async receipt(paymentId: string) {
    const pay = await this.prisma.payment.findUnique({ where: { id: paymentId }, select: { invoiceId: true, receiptNumber: true, invoice: { select: { hospitalId: true, patientId: true } } } });
    if (!pay) return null;
    const v = await this.billing.portalInvoice(pay.invoice.patientId, pay.invoiceId);
    return this.save({
      kind: 'PAYMENT_RECEIPT', sourceId: paymentId, sourceKey: `pay:${paymentId}`, hospitalId: pay.invoice.hospitalId, patientId: pay.invoice.patientId, number: pay.receiptNumber, title: 'Payment receipt', releasedToPatient: true,
      build: (c) => receiptSpec(v, paymentId, c),
    });
  }

  async discharge(admissionId: string) {
    const a = await this.prisma.admission.findUnique({
      where: { id: admissionId },
      include: { department: { select: { name: true } }, attendingDoctor: { select: { user: { select: { fullName: true } } } }, patient: { select: { globalPatientId: true, fullName: true, dateOfBirth: true, gender: true } }, dischargeSummary: { include: { finalizedBy: { select: { user: { select: { fullName: true } } } } } } },
    });
    const s = a?.dischargeSummary;
    if (!a || !s || s.status !== 'FINAL' || !s.releasedToPatient) return null;
    return this.save({
      kind: 'DISCHARGE_SUMMARY', sourceId: admissionId, sourceKey: `dis:${s.id}:${s.finalizedAt?.getTime() ?? 0}`, hospitalId: a.hospitalId, patientId: a.patientId, number: a.admissionNumber, title: 'Discharge summary', releasedToPatient: true,
      build: (c) =>
        dischargeSpec(
          {
            admissionNumber: a.admissionNumber, department: a.department.name, doctor: a.attendingDoctor.user.fullName,
            admittedAt: a.admittedAt?.toISOString() ?? null, dischargedAt: a.dischargedAt?.toISOString() ?? null,
            patient: { ...a.patient, dateOfBirth: a.patient.dateOfBirth.toISOString().slice(0, 10) },
            summary: { ...s, signedAt: s.finalizedAt?.toISOString() ?? null, signedBy: s.finalizedBy?.user.fullName ?? null },
          },
          c,
        ),
    });
  }

  private async save(o: { kind: DocumentKind; sourceId: string; sourceKey: string; hospitalId: string; patientId: string; number: string; title: string; releasedToPatient: boolean; build: (c: Ctx) => DocSpec }) {
    const existing = await this.prisma.document.findUnique({ where: { sourceKey: o.sourceKey }, select: { id: true } });
    if (existing) return existing;
    const h = await this.prisma.hospital.findUniqueOrThrow({ where: { id: o.hospitalId }, select: { name: true, addressLine1: true, addressLine2: true, city: true, state: true, postalCode: true, phone: true, email: true, timezone: true, settings: true } });
    const settings = (h.settings ?? {}) as Record<string, unknown>;
    const id = randomUUID();
    const generatedAt = new Date();
    const spec = o.build({
      hospital: {
        name: h.name,
        address: [h.addressLine1, h.addressLine2, h.city, h.state, h.postalCode].filter(Boolean).join(', ') || null,
        phone: h.phone, email: h.email,
        registrationNumber: typeof settings.registrationNumber === 'string' ? settings.registrationNumber : null,
        footer: typeof settings.documentFooter === 'string' ? settings.documentFooter : null,
      },
      timeZone: h.timezone, documentId: id, generatedAt,
    });
    const pdf = await renderPdf(spec);
    const stored = await this.storage.put('documents', pdf);
    try {
      return await this.prisma.$transaction(async (tx) => {
        const last = await tx.document.findFirst({ where: { kind: o.kind, sourceId: o.sourceId }, orderBy: { version: 'desc' }, select: { version: true } });
        await tx.document.updateMany({ where: { kind: o.kind, sourceId: o.sourceId, status: 'CURRENT' }, data: { status: 'SUPERSEDED', statusChangedAt: generatedAt } });
        const safe = `${o.title} ${o.number}`.replace(/[^A-Za-z0-9 ._-]+/g, '-');
        return tx.document.create({
          data: {
            id, hospitalId: o.hospitalId, patientId: o.patientId, kind: o.kind, sourceId: o.sourceId, sourceKey: o.sourceKey, number: o.number, title: o.title,
            version: (last?.version ?? 0) + 1, releasedToPatient: o.releasedToPatient, fileName: `${safe}.pdf`, storageKey: stored.key, sha256: stored.sha256, sizeBytes: stored.size, generatedAt,
          },
          select: { id: true },
        });
      });
    } catch (e) {
      await this.storage.remove(stored.key);
      if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002') {
        return this.prisma.document.findUnique({ where: { sourceKey: o.sourceKey }, select: { id: true } });
      }
      throw e;
    }
  }

  /**
   * Saves copies of records finalized before saved documents existed (or whose event failed for good).
   * Safe to run again: a state that already has a copy is skipped.
   */
  async backfill(log: (m: string) => void = () => undefined): Promise<Record<string, number>> {
    const out: Record<string, number> = {};
    const run = async (name: string, ids: string[], fn: (id: string) => Promise<unknown>) => {
      let n = 0;
      for (const id of ids) {
        try {
          if (await fn(id)) n++;
        } catch (e) {
          log(`${name} ${id}: ${(e as Error).message}`);
        }
      }
      out[name] = n;
    };
    const has = async (kind: DocumentKind) => new Set((await this.prisma.document.findMany({ where: { kind }, select: { sourceId: true }, distinct: ['sourceId'] })).map((d) => d.sourceId));
    const skip = async (kind: DocumentKind, ids: string[]) => { const s = await has(kind); return ids.filter((i) => !s.has(i)); };
    await run('prescriptions', await skip('PRESCRIPTION', (await this.prisma.prescription.findMany({ where: { finalizedAt: { not: null }, status: { not: 'CANCELLED' } }, select: { id: true } })).map((r) => r.id)), (id) => this.prescription(id));
    await run('consultations', await skip('CONSULTATION_SUMMARY', (await this.prisma.consultation.findMany({ where: { status: 'FINALIZED', releasedToPatient: true }, select: { id: true } })).map((r) => r.id)), (id) => this.consultation(id));
    await run('labReports', await skip('LAB_REPORT', (await this.prisma.labOrder.findMany({ where: { report: { isNot: null } }, select: { id: true } })).map((r) => r.id)), (id) => this.lab(id));
    await run('radiologyReports', await skip('RADIOLOGY_REPORT', (await this.prisma.radiologyOrder.findMany({ where: { releasedVersion: { not: null } }, select: { id: true } })).map((r) => r.id)), (id) => this.radiology(id));
    await run('invoices', await skip('INVOICE', (await this.prisma.invoice.findMany({ where: { status: { not: 'DRAFT' } }, select: { id: true } })).map((r) => r.id)), (id) => this.invoice(id));
    await run('receipts', await skip('PAYMENT_RECEIPT', (await this.prisma.payment.findMany({ select: { id: true } })).map((r) => r.id)), (id) => this.receipt(id));
    await run('dischargeSummaries', await skip('DISCHARGE_SUMMARY', (await this.prisma.dischargeSummary.findMany({ where: { status: 'FINAL', releasedToPatient: true }, select: { admissionId: true } })).map((r) => r.admissionId)), (id) => this.discharge(id));
    return out;
  }

  // ─────────── Email ───────────

  /** What the patient's email about this event carries. Only current, released copies of this patient. */
  async emailContent(ev: NotifiedEvent, patientId: string): Promise<EmailContent> {
    const p = (ev.payload ?? {}) as Record<string, string | null | undefined>;
    const out: EmailContent = { lines: [], attachments: [], omitted: false };
    let room = EMAIL_ATTACHMENT_BYTES;
    const attach = async (f: { storageKey: string; fileName: string; contentType: string; sizeBytes: number }) => {
      if (f.sizeBytes > room) {
        out.omitted = true;
        return;
      }
      const stream = await this.storage.open(f.storageKey);
      if (!stream) throw new Error(`Stored file missing for ${f.fileName}`);
      out.attachments.push({ fileName: f.fileName, contentType: f.contentType, content: await readAll(stream) });
      room -= f.sizeBytes;
    };
    const document = async (kind: DocumentKind, sourceId: string | null | undefined) => {
      if (!sourceId) return;
      const d = await this.prisma.document.findFirst({ where: { kind, sourceId, patientId, status: 'CURRENT', releasedToPatient: true }, select: { storageKey: true, fileName: true, sizeBytes: true } });
      if (d) await attach({ ...d, contentType: 'application/pdf' });
    };
    switch (ev.eventType) {
      case 'prescription.created':
        await document('PRESCRIPTION', p.prescriptionId);
        break;
      case 'consultation.finalized':
        await document('CONSULTATION_SUMMARY', p.consultationId);
        break;
      case 'lab.report.released':
        await document('LAB_REPORT', p.orderId);
        break;
      case 'radiology.report.verified': {
        await document('RADIOLOGY_REPORT', p.orderId);
        // Pictures and PDFs open anywhere; DICOM files need a viewer, so they stay in the portal.
        const files = await this.prisma.radiologyAttachment.findMany({ where: { orderId: p.orderId!, order: { patientId, releasedVersion: { not: null } }, OR: [{ contentType: { startsWith: 'image/' } }, { contentType: 'application/pdf' }] }, orderBy: { createdAt: 'asc' } });
        for (const f of files) await attach(f);
        break;
      }
      case 'billing.invoice.created':
        await document('INVOICE', p.invoiceId ?? ev.aggregateId);
        break;
      case 'billing.payment.received':
        await document('PAYMENT_RECEIPT', p.paymentId);
        break;
      case 'discharge_summary.released':
        await document('DISCHARGE_SUMMARY', p.admissionId);
        break;
      case 'lab.order.created': {
        const items = await this.prisma.labOrderItem.findMany({ where: { orderId: ev.aggregateId, status: { not: 'CANCELLED' }, order: { patientId } }, select: { testName: true }, orderBy: { createdAt: 'asc' } });
        out.lines.push(...items.map((i) => `• ${i.testName}`));
        break;
      }
      case 'radiology.order.created':
      case 'radiology.order.scheduled': {
        const o = await this.prisma.radiologyOrder.findFirst({ where: { id: ev.aggregateId, patientId }, select: { serviceName: true, service: { select: { preparationInstructions: true } } } });
        if (o) out.lines.push(`• ${o.serviceName}`, ...(o.service.preparationInstructions ? [`How to prepare: ${o.service.preparationInstructions}`] : []));
        break;
      }
      case 'pharmacy.dispensed': {
        const items = await this.prisma.dispensationItem.findMany({ where: { dispensationId: ev.aggregateId, quantityDispensed: { gt: 0 }, dispensation: { patientId } }, select: { quantityDispensed: true, prescriptionItem: { select: { medicineName: true, strength: true, dose: true, frequency: true, sortOrder: true } } }, orderBy: { prescriptionItem: { sortOrder: 'asc' } } });
        out.lines.push(...items.map((i) => `• ${[i.prescriptionItem.medicineName, i.prescriptionItem.strength].filter(Boolean).join(' ')} × ${i.quantityDispensed}: ${i.prescriptionItem.dose}, ${i.prescriptionItem.frequency}`));
        break;
      }
    }
    return out;
  }

  private async setStatus(kind: DocumentKind, sourceId: string, status: 'SUPERSEDED' | 'CANCELLED') {
    const r = await this.prisma.document.updateMany({ where: { kind, sourceId, status: 'CURRENT' }, data: { status, statusChangedAt: new Date() } });
    return r.count;
  }

  // ─────────── Reading ───────────

  private allowedKinds(ctx: ClinicalCtx): DocumentKind[] {
    return (Object.keys(KIND_ACCESS) as DocumentKind[]).filter((k) => KIND_ACCESS[k].perms.some((p) => has(ctx, p)));
  }

  /** Staff: saved documents of a patient (or of one record) at this hospital, limited to the kinds the user may open. */
  async listForStaff(ctx: ClinicalCtx, q: { patientId?: string; sourceId?: string }, breakGlassReason?: string) {
    if (!q.patientId && !q.sourceId) throw Errors.badRequest('Give patientId or sourceId', 'VALIDATION_FAILED');
    const kinds = this.allowedKinds(ctx);
    if (!kinds.length) throw Errors.forbidden('You cannot open saved documents');
    const rows = await this.prisma.document.findMany({
      where: { hospitalId: ctx.scope.hospitalId, kind: { in: kinds }, ...(q.patientId ? { patientId: q.patientId } : {}), ...(q.sourceId ? { sourceId: q.sourceId } : {}) },
      select: { ...SELECT, patientId: true },
      orderBy: [{ generatedAt: 'desc' }],
      take: 200,
    });
    // Clinical copies need the same care relationship as the records themselves.
    const clinicalPatients = [...new Set(rows.filter((r) => KIND_ACCESS[r.kind].clinical).map((r) => r.patientId))];
    const readable = new Set<string>();
    for (const pid of clinicalPatients) {
      try {
        await this.care.assertRead(ctx, pid, 'saved_documents', breakGlassReason);
        readable.add(pid);
      } catch (e) {
        if (rows.every((r) => KIND_ACCESS[r.kind].clinical)) throw e;
      }
    }
    return rows.filter((r) => !KIND_ACCESS[r.kind].clinical || readable.has(r.patientId)).map(({ patientId: _p, ...r }) => view(r));
  }

  async openForStaff(ctx: ClinicalCtx, id: string, client: ClientInfo, breakGlassReason?: string) {
    const d = await this.prisma.document.findFirst({ where: { id, hospitalId: ctx.scope.hospitalId } });
    if (!d) throw Errors.notFound('Document');
    requireAny(ctx, ...KIND_ACCESS[d.kind].perms);
    if (KIND_ACCESS[d.kind].clinical) await this.care.assertRead(ctx, d.patientId, 'saved_documents', breakGlassReason);
    return this.stream(d, ctx.auth.userId, 'staff', client);
  }

  async listForPatient(patientId: string) {
    const rows = await this.prisma.document.findMany({ where: { patientId, releasedToPatient: true }, select: SELECT, orderBy: { generatedAt: 'desc' }, take: 500 });
    return rows.map(view);
  }

  async openForPatient(patientId: string, userId: string, id: string, client: ClientInfo) {
    const d = await this.prisma.document.findFirst({ where: { id, patientId, releasedToPatient: true } });
    if (!d) throw Errors.notFound('Document');
    return this.stream(d, userId, 'patient', client);
  }

  private async stream(d: { id: string; storageKey: string; fileName: string; sizeBytes: number }, userId: string, via: 'staff' | 'patient', client: ClientInfo) {
    const stream = await this.storage.open(d.storageKey);
    if (!stream) {
      this.log.error(`Saved document ${d.id} is missing its file`);
      throw Errors.notFound('Document file');
    }
    await this.prisma.documentAccessLog.create({ data: { documentId: d.id, userId, via, requestId: client.requestId ?? null, ipAddress: client.ipAddress ?? null } });
    return { stream, fileName: d.fileName, contentType: 'application/pdf', size: d.sizeBytes };
  }
}
