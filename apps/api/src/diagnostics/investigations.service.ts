import { Injectable } from '@nestjs/common';
import { AuditService } from '../audit/audit.service';
import { Errors } from '../common/http/app-exception';
import { PrismaService } from '../common/prisma/prisma.service';
import { CareAccessService } from '../clinical/care-access.service';
import { requireStaff, type ClinicalCtx } from '../clinical/context';
import { LabService, ORDER_INCLUDE, orderStatus, visibleVersion } from './lab.service';
import { RAD_INCLUDE, RadiologyService } from './radiology.service';
import { StorageService } from './storage.service';

const PERSON = { select: { id: true, user: { select: { fullName: true } } } } as const;

/** Read models across lab and radiology: a visit's investigations, the doctor's inbox and the patient portal. */
@Injectable()
export class InvestigationsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly care: CareAccessService,
    private readonly lab: LabService,
    private readonly radiology: RadiologyService,
    private readonly storage: StorageService,
  ) {}

  async forVisit(ctx: ClinicalCtx, visitId: string, breakGlassReason?: string) {
    const visit = await this.prisma.visit.findFirst({ where: { id: visitId, hospitalId: ctx.scope.hospitalId }, select: { id: true, patientId: true } });
    if (!visit) throw Errors.notFound('Visit');
    await this.care.assertRead(ctx, visit.patientId, 'investigations', breakGlassReason);
    const [lab, rad] = await Promise.all([
      this.prisma.labOrder.findMany({ where: { visitId, hospitalId: ctx.scope.hospitalId }, include: ORDER_INCLUDE, orderBy: { createdAt: 'asc' } }),
      this.prisma.radiologyOrder.findMany({ where: { visitId, hospitalId: ctx.scope.hospitalId }, include: RAD_INCLUDE, orderBy: { createdAt: 'asc' } }),
    ]);
    return { lab: lab.map((o) => this.lab.view(ctx, o, 'clinician')), radiology: rad.map((o) => this.radiology.view(o, 'clinician')) };
  }

  /** Verified results for orders the doctor placed that they have not reviewed since, plus open critical alerts. */
  async doctorInbox(ctx: ClinicalCtx) {
    const staffId = requireStaff(ctx);
    const hospitalId = ctx.scope.hospitalId;
    const [labOrders, radOrders, alerts] = await Promise.all([
      this.prisma.labOrder.findMany({
        where: { hospitalId, orderedByStaffId: staffId, items: { some: { verifiedAt: { not: null } } } },
        include: { patient: { select: { id: true, globalPatientId: true, fullName: true } }, items: { select: { testName: true, status: true, verifiedAt: true, resultVersion: true, results: { select: { flag: true, version: true } } } } },
        orderBy: { updatedAt: 'desc' },
        take: 200,
      }),
      this.prisma.radiologyOrder.findMany({
        where: { hospitalId, orderedByStaffId: staffId, releasedVersion: { not: null } },
        include: { patient: { select: { id: true, globalPatientId: true, fullName: true } } },
        orderBy: { updatedAt: 'desc' },
        take: 200,
      }),
      this.prisma.labCriticalAlert.findMany({
        where: { hospitalId, doctorStaffId: staffId, acknowledgedAt: null },
        include: { patient: { select: { id: true, globalPatientId: true, fullName: true } }, orderItem: { select: { testName: true, orderId: true } } },
        orderBy: { raisedAt: 'asc' },
      }),
    ]);
    const lab = labOrders
      .map((o) => {
        const latest = Math.max(...o.items.map((i) => i.verifiedAt?.getTime() ?? 0));
        const abnormal = o.items.reduce((n, i) => {
          const v = visibleVersion(i);
          return n + (v === null ? 0 : i.results.filter((r) => r.version === v && r.flag !== 'NORMAL').length);
        }, 0);
        return { o, latest, abnormal };
      })
      .filter(({ o, latest }) => !o.reviewedAt || o.reviewedAt.getTime() < latest)
      .map(({ o, abnormal }) => ({
        id: o.id,
        orderNumber: o.orderNumber,
        priority: o.priority,
        createdAt: o.createdAt.toISOString(),
        status: orderStatus(o.items),
        patient: o.patient,
        tests: o.items.map((i) => i.testName),
        abnormalValues: abnormal,
      }));
    const radiology = radOrders
      .filter((o) => !o.reviewedAt || (o.verifiedAt && o.reviewedAt < o.verifiedAt))
      .map((o) => ({ id: o.id, orderNumber: o.orderNumber, reportNumber: o.reportNumber, serviceName: o.serviceName, modality: o.modality, priority: o.priority, verifiedAt: o.verifiedAt?.toISOString() ?? null, patient: o.patient }));
    return {
      criticalAlerts: alerts.map((a) => ({ id: a.id, raisedAt: a.raisedAt.toISOString(), parameterName: a.parameterName, value: a.value, flag: a.flag, testName: a.orderItem.testName, orderId: a.orderItem.orderId, patient: a.patient })),
      lab,
      radiology,
    };
  }

  // ───────────── Patient portal (released results only) ─────────────

  async portalLabReports(patientId: string) {
    const orders = await this.prisma.labOrder.findMany({
      where: { patientId, report: { isNot: null } },
      include: {
        hospital: { select: { id: true, name: true } },
        report: { select: { reportNumber: true } },
        orderedBy: PERSON,
        items: { select: { testName: true, status: true, releasedVersion: true, releasedAt: true, results: { select: { flag: true, version: true } } } },
      },
      orderBy: { createdAt: 'desc' },
      take: 200,
    });
    return orders.map((o) => {
      const released = o.items.filter((i) => i.releasedVersion !== null);
      return {
        id: o.id,
        reportNumber: o.report!.reportNumber,
        orderNumber: o.orderNumber,
        orderedAt: o.createdAt.toISOString(),
        releasedAt: released.reduce<Date | null>((m, i) => (i.releasedAt && (!m || i.releasedAt > m) ? i.releasedAt : m), null)?.toISOString() ?? null,
        hospital: o.hospital,
        doctor: o.orderedBy.user.fullName,
        tests: o.items.filter((i) => i.status !== 'CANCELLED').map((i) => ({ name: i.testName, ready: i.releasedVersion !== null })),
        complete: o.items.every((i) => i.status === 'CANCELLED' || i.releasedVersion !== null),
        outsideRange: released.reduce((n, i) => n + i.results.filter((r) => r.version === i.releasedVersion && r.flag !== 'NORMAL').length, 0),
      };
    });
  }

  async portalLabReport(patientId: string, orderId: string) {
    const o = await this.prisma.labOrder.findFirst({
      where: { id: orderId, patientId, report: { isNot: null } },
      include: {
        hospital: { select: { name: true, addressLine1: true, city: true, state: true, phone: true } },
        report: { select: { reportNumber: true } },
        patient: { select: { globalPatientId: true, fullName: true, dateOfBirth: true, gender: true } },
        orderedBy: PERSON,
        samples: { where: { status: { not: 'REJECTED' } }, select: { id: true, sampleNumber: true, collectedAt: true } },
        items: {
          orderBy: { createdAt: 'asc' },
          include: { test: { select: { parameters: { select: { id: true, name: true, sortOrder: true } } } }, results: true, verifications: { where: { approved: true }, include: { staff: PERSON }, orderBy: { createdAt: 'desc' } } },
        },
      },
    });
    if (!o) throw Errors.notFound('Lab report');
    return {
      id: o.id,
      reportNumber: o.report!.reportNumber,
      orderNumber: o.orderNumber,
      orderedAt: o.createdAt.toISOString(),
      hospital: o.hospital,
      patient: { ...o.patient, dateOfBirth: o.patient.dateOfBirth.toISOString().slice(0, 10) },
      doctor: o.orderedBy.user.fullName,
      tests: o.items
        .filter((i) => i.status !== 'CANCELLED')
        .map((i) => {
          const v = i.releasedVersion;
          const names = new Map(i.test.parameters.map((p) => [p.id, p]));
          const verifier = v === null ? null : i.verifications.find((x) => x.version === v);
          const sample = o.samples.find((s) => s.id === i.sampleId);
          return {
            name: i.testName,
            ready: v !== null,
            version: v,
            underCorrection: v !== null && i.resultVersion > v,
            collectedAt: sample?.collectedAt.toISOString() ?? null,
            sampleNumber: sample?.sampleNumber ?? null,
            releasedAt: i.releasedAt?.toISOString() ?? null,
            verifiedBy: verifier?.staff.user.fullName ?? null,
            results:
              v === null
                ? []
                : i.results
                    .filter((r) => r.version === v)
                    .sort((a, b) => (names.get(a.parameterId)?.sortOrder ?? 0) - (names.get(b.parameterId)?.sortOrder ?? 0))
                    .map((r) => ({ name: names.get(r.parameterId)?.name ?? 'Parameter', value: r.value, unit: r.unit, referenceText: r.referenceText, flag: r.flag, comment: r.comment })),
          };
        }),
    };
  }

  async portalRadiologyReports(patientId: string) {
    const rows = await this.prisma.radiologyOrder.findMany({
      where: { patientId, releasedVersion: { not: null } },
      include: { hospital: { select: { id: true, name: true } }, orderedBy: PERSON },
      orderBy: { createdAt: 'desc' },
      take: 200,
    });
    return rows.map((o) => ({
      id: o.id,
      reportNumber: o.reportNumber,
      orderNumber: o.orderNumber,
      serviceName: o.serviceName,
      modality: o.modality,
      performedAt: o.completedAt?.toISOString() ?? o.startedAt?.toISOString() ?? null,
      hospital: o.hospital,
      doctor: o.orderedBy.user.fullName,
      underCorrection: o.reportVersion > (o.releasedVersion ?? 0),
    }));
  }

  async portalRadiologyReport(patientId: string, orderId: string) {
    const o = await this.prisma.radiologyOrder.findFirst({
      where: { id: orderId, patientId, releasedVersion: { not: null } },
      include: {
        hospital: { select: { name: true, addressLine1: true, city: true, state: true, phone: true } },
        patient: { select: { globalPatientId: true, fullName: true, dateOfBirth: true, gender: true } },
        orderedBy: PERSON,
        reports: { where: { status: 'FINAL' }, include: { verifiedBy: PERSON, author: PERSON } },
        attachments: { select: { id: true, fileName: true, contentType: true, sizeBytes: true, createdAt: true } },
      },
    });
    if (!o) throw Errors.notFound('Radiology report');
    const r = o.reports.find((x) => x.version === o.releasedVersion)!;
    return {
      id: o.id,
      reportNumber: o.reportNumber,
      orderNumber: o.orderNumber,
      serviceName: o.serviceName,
      modality: o.modality,
      performedAt: o.completedAt?.toISOString() ?? null,
      hospital: o.hospital,
      patient: { ...o.patient, dateOfBirth: o.patient.dateOfBirth.toISOString().slice(0, 10) },
      doctor: o.orderedBy.user.fullName,
      underCorrection: o.reportVersion > (o.releasedVersion ?? 0),
      report: { version: r.version, findings: r.findings, impression: r.impression, author: r.author.user.fullName, verifiedBy: r.verifiedBy?.user.fullName ?? null, verifiedAt: r.verifiedAt?.toISOString() ?? null, correctionReason: r.correctionReason },
      attachments: o.attachments.map((a) => ({ ...a, createdAt: a.createdAt.toISOString() })),
    };
  }

  async portalDownload(patientId: string, userId: string, attachmentId: string) {
    const a = await this.prisma.radiologyAttachment.findFirst({ where: { id: attachmentId, order: { patientId, releasedVersion: { not: null } } }, include: { order: { select: { hospitalId: true } } } });
    if (!a) throw Errors.notFound('Attachment');
    const stream = await this.storage.open(a.storageKey);
    if (!stream) throw Errors.notFound('Attachment file');
    await this.audit.record({ actorType: 'USER', actorUserId: userId, action: 'document.downloaded', entityType: 'RadiologyAttachment', entityId: a.id, hospitalId: a.order.hospitalId, metadata: { orderId: a.orderId, via: 'portal' } });
    return { stream, fileName: a.fileName, contentType: a.contentType, size: a.sizeBytes };
  }
}
