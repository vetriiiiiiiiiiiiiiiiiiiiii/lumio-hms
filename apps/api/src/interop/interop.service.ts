import { HttpStatus, Inject, Injectable } from '@nestjs/common';
import type { Prisma } from '@lumio/db';
import { AuditService } from '../audit/audit.service';
import type { ClinicalCtx } from '../clinical/context';
import { CareAccessService } from '../clinical/care-access.service';
import { APP_CONFIG, type AppConfig } from '../common/config/env';
import { AppException, Errors } from '../common/http/app-exception';
import type { ClientInfo } from '../common/http/request-context';
import { PrismaService } from '../common/prisma/prisma.service';
import { InvestigationsService } from '../diagnostics/investigations.service';
import { DicomWebClient } from './dicomweb';
import { buildFhirBundle, type FhirInput } from './fhir';

const n = (v: Prisma.Decimal | number | null) => (v === null ? null : Number(v));

/**
 * Interoperability: FHIR R4 export of a patient's record, and the imaging archive (DICOMweb).
 * The ABDM connection itself lives in the abdm module; this service supplies it each visit's records.
 */
@Injectable()
export class InteropService {
  readonly pacs: DicomWebClient;

  constructor(
    private readonly prisma: PrismaService,
    private readonly care: CareAccessService,
    private readonly investigations: InvestigationsService,
    private readonly audit: AuditService,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
  ) {
    this.pacs = new DicomWebClient({ url: config.DICOMWEB_URL, token: config.DICOMWEB_TOKEN, username: config.DICOMWEB_USERNAME, password: config.DICOMWEB_PASSWORD, viewerUrl: config.DICOMWEB_VIEWER_URL });
  }

  status() {
    return {
      fhirExport: { available: true, version: 'R4', note: 'Plain FHIR R4 core resources; no national profile is claimed.' },
      imaging: this.pacs.configured ? { connected: true, protocol: 'DICOMweb QIDO-RS', auth: this.pacs.authKind, viewer: this.pacs.hasViewer } : { connected: false, needs: 'DICOMWEB_URL (and DICOMWEB_TOKEN or DICOMWEB_USERNAME/PASSWORD if the archive needs them)' },
      abdm: this.config.ABDM_GATEWAY_URL && this.config.ABDM_CLIENT_ID && this.config.ABDM_GATEWAY_JWKS_URL
        ? { connected: true, role: 'HIP', details: '/platform/abdm' }
        : { connected: false, needs: 'ABDM sandbox or production client credentials, the gateway key URL, and each hospital\'s HIP id (see /platform/abdm)' },
    };
  }

  /** Staff export: this hospital's records for the patient, after the care-relationship check. Audited. */
  async exportForStaff(ctx: ClinicalCtx, patientId: string, breakGlassReason: string | undefined) {
    const mode = await this.care.assertRead(ctx, patientId, 'fhir_export', breakGlassReason);
    const bundle = await this.bundle(patientId, { hospitalId: ctx.scope.hospitalId, patientView: false });
    await this.audit.record({
      actorType: 'USER', actorUserId: ctx.auth.userId, action: 'patient.fhir_exported', entityType: 'Patient', entityId: patientId,
      hospitalId: ctx.scope.hospitalId, organizationId: ctx.scope.organizationId, accessVia: ctx.scope.via,
      metadata: { access: mode, resources: (bundle.entry as unknown[]).length, ...(breakGlassReason ? { reason: breakGlassReason } : {}) }, ...(ctx.actor.client ?? {}),
    });
    return bundle;
  }

  /** Patient export: everything released to them, from every hospital. Audited. */
  async exportForPatient(userId: string, patientId: string, client: ClientInfo) {
    const bundle = await this.bundle(patientId, { patientView: true });
    await this.audit.record({ actorType: 'PATIENT', actorUserId: userId, action: 'patient.fhir_exported', entityType: 'Patient', entityId: patientId, metadata: { access: 'self', resources: (bundle.entry as unknown[]).length }, ...client });
    return bundle;
  }

  /** Studies the imaging archive holds for a radiology order (accession number = order number). */
  async studiesForOrder(hospitalId: string, orderId: string) {
    const order = await this.prisma.radiologyOrder.findFirst({ where: { id: orderId, hospitalId }, select: { orderNumber: true, patient: { select: { globalPatientId: true } } } });
    if (!order) throw Errors.notFound('Radiology order');
    if (!this.pacs.configured) return { connected: false as const, studies: [] };
    try {
      return { connected: true as const, studies: await this.pacs.findStudies({ accessionNumber: order.orderNumber, patientId: order.patient.globalPatientId }) };
    } catch (e) {
      if (/refused the credentials/.test((e as Error).message)) throw new AppException(HttpStatus.BAD_GATEWAY, 'PACS_AUTH_FAILED', 'The imaging archive refused our credentials. Check the PACS user name, password or token.');
      throw new AppException(HttpStatus.BAD_GATEWAY, 'PACS_UNAVAILABLE', 'The imaging archive did not answer. Try again, or check the PACS connection.');
    }
  }

  private async bundle(patientId: string, o: { hospitalId?: string; patientView: boolean }) {
    return buildFhirBundle(await this.records(patientId, o));
  }

  /**
   * The patient's records as FHIR input. patientView keeps only what is released to the patient;
   * visitId narrows it to one visit (an ABDM care context).
   */
  async records(patientId: string, o: { hospitalId?: string; patientView: boolean; visitId?: string }): Promise<FhirInput> {
    const where = { ...(o.hospitalId ? { hospitalId: o.hospitalId } : {}), ...(o.visitId ? { visitId: o.visitId } : {}) };
    const visitWhere = { ...(o.hospitalId ? { hospitalId: o.hospitalId } : {}), ...(o.visitId ? { id: o.visitId } : {}) };
    // Patients see clinical notes only from finalized consultations released to them.
    const releasedVisit = o.patientView ? { consultation: { finalizedAt: { not: null }, releasedToPatient: true } } : {};
    const [patient, visits, vitals, diagnoses, allergies, prescriptions, labOrders, radOrders] = await Promise.all([
      this.prisma.patient.findUnique({ where: { id: patientId }, include: { contacts: { select: { type: true, value: true, isPrimary: true } } } }),
      this.prisma.visit.findMany({ where: { patientId, ...visitWhere }, include: { hospital: { select: { name: true } }, department: { select: { name: true } }, doctor: { select: { user: { select: { fullName: true } } } } }, orderBy: { checkedInAt: 'asc' } }),
      this.prisma.vital.findMany({ where: { patientId, enteredInError: false, ...where, ...(o.patientView ? { visit: releasedVisit } : {}) }, orderBy: { recordedAt: 'asc' } }),
      this.prisma.diagnosis.findMany({ where: { patientId, status: { not: 'ENTERED_IN_ERROR' }, ...where, ...(o.patientView ? { consultation: { finalizedAt: { not: null }, releasedToPatient: true } } : {}) }, orderBy: { createdAt: 'asc' } }),
      this.prisma.allergy.findMany({ where: { patientId, status: { not: 'ENTERED_IN_ERROR' }, ...(o.hospitalId ? { hospitalId: o.hospitalId } : {}) }, orderBy: { createdAt: 'asc' } }),
      this.prisma.prescription.findMany({ where: { patientId, status: { in: ['FINALIZED', 'CANCELLED'] }, ...where }, include: { items: { orderBy: { sortOrder: 'asc' } }, prescriber: { select: { user: { select: { fullName: true } } } } }, orderBy: { createdAt: 'asc' } }),
      this.prisma.labOrder.findMany({ where: { patientId, report: { isNot: null }, ...where }, select: { id: true } }),
      this.prisma.radiologyOrder.findMany({ where: { patientId, releasedVersion: { not: null }, ...where }, select: { id: true } }),
    ]);
    if (!patient) throw Errors.notFound('Patient');
    const labs = await Promise.all(labOrders.map((l) => this.investigations.portalLabReport(patientId, l.id)));
    const rads = await Promise.all(radOrders.map((r) => this.investigations.portalRadiologyReport(patientId, r.id)));
    const input: FhirInput = {
      patient: { id: patient.id, globalPatientId: patient.globalPatientId, fullName: patient.fullName, dateOfBirth: patient.dateOfBirth, gender: patient.gender, contacts: patient.contacts },
      visits: visits.map((v) => ({ id: v.id, visitNumber: v.visitNumber, type: v.type, status: v.status, checkedInAt: v.checkedInAt, completedAt: v.completedAt, hospitalName: v.hospital.name, departmentName: v.department.name, doctorName: v.doctor.user.fullName })),
      vitals: vitals.map((v) => ({ id: v.id, visitId: v.visitId, recordedAt: v.recordedAt, temperatureC: n(v.temperatureC), pulseBpm: v.pulseBpm, respiratoryRate: v.respiratoryRate, systolicMmHg: v.systolicMmHg, diastolicMmHg: v.diastolicMmHg, spo2Percent: v.spo2Percent, weightKg: n(v.weightKg), heightCm: n(v.heightCm), bloodGlucoseMgDl: v.bloodGlucoseMgDl })),
      diagnoses: diagnoses.map((d) => ({ id: d.id, visitId: d.visitId, icdCode: d.icdCode, description: d.description, type: d.type, status: d.status, createdAt: d.createdAt })),
      allergies: allergies.map((a) => ({ id: a.id, allergen: a.allergen, category: a.category, reaction: a.reaction, severity: a.severity, status: a.status, createdAt: a.createdAt })),
      prescriptions: prescriptions.map((p) => ({
        id: p.id, prescriptionNumber: p.prescriptionNumber, visitId: p.visitId, status: p.status, version: p.version, finalizedAt: p.finalizedAt, prescriberName: p.prescriber.user.fullName,
        items: p.items.map((i) => ({ medicineName: i.medicineName, strength: i.strength, form: i.form, dose: i.dose, route: i.route, frequency: i.frequency, durationDays: i.durationDays, quantity: n(i.quantity), instructions: i.instructions })),
      })),
      labReports: labs.map((l) => ({ orderId: l.id, reportNumber: l.reportNumber, orderedAt: l.orderedAt, doctor: l.doctor, tests: l.tests })),
      radiologyReports: rads.map((r) => ({ orderId: r.id, reportNumber: r.reportNumber, serviceName: r.serviceName, modality: r.modality, performedAt: r.performedAt, doctor: r.doctor, report: r.report })),
    };
    return input;
  }
}
