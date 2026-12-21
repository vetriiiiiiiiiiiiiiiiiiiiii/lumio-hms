import { portalProfileWhere } from '../common/auth/portal-profile';
import { Controller, Get, Param, ParseUUIDPipe } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { CurrentAuth, SelfAccess } from '../common/auth/decorators';
import { Errors } from '../common/http/app-exception';
import type { AuthContext } from '../common/http/request-context';
import { PrismaService } from '../common/prisma/prisma.service';
import { TimelineService } from './timeline.service';
import { PRESCRIPTION_INCLUDE, toPrescriptionView } from './views';

const uuidPipe = new ParseUUIDPipe({ version: '4' });

/** What a patient sees of their own clinical record: only finalized, released items. */
@ApiTags('patient portal')
@ApiBearerAuth()
@Controller('patients/me')
export class PortalClinicalController {
  constructor(
    private readonly prisma: PrismaService,
    private readonly timeline: TimelineService,
  ) {}

  private async patientId(auth: AuthContext) {
    const account = await this.prisma.patientPortalAccount.findFirst({ where: portalProfileWhere(auth), select: { patientId: true } });
    if (!account) throw Errors.notFound('Patient profile');
    return account.patientId;
  }

  @Get('visits')
  @SelfAccess('self.records.read')
  @ApiOperation({ summary: 'My visits with released consultation summaries' })
  async visits(@CurrentAuth() auth: AuthContext) {
    const patientId = await this.patientId(auth);
    const visits = await this.prisma.visit.findMany({
      where: { patientId },
      orderBy: { checkedInAt: 'desc' },
      take: 100,
      include: {
        hospital: { select: { id: true, name: true } },
        department: { select: { name: true } },
        doctor: { select: { user: { select: { fullName: true } }, doctorProfile: { select: { specialization: true } } } },
        consultation: {
          include: { diagnoses: { where: { status: { not: 'ENTERED_IN_ERROR' } }, select: { id: true, description: true, icdCode: true, type: true, isPrimary: true, status: true } } },
        },
        prescriptions: { where: { status: { in: ['FINALIZED', 'SUPERSEDED', 'CANCELLED'] }, finalizedAt: { not: null } }, select: { id: true, prescriptionNumber: true, status: true } },
      },
    });
    return visits.map((v) => {
      const c = v.consultation && v.consultation.status === 'FINALIZED' && v.consultation.releasedToPatient ? v.consultation : null;
      return {
        id: v.id,
        visitNumber: v.visitNumber,
        date: v.checkedInAt.toISOString(),
        status: v.status,
        hospital: v.hospital,
        department: v.department.name,
        doctor: { fullName: v.doctor.user.fullName, specialization: v.doctor.doctorProfile?.specialization ?? null },
        consultation: c
          ? {
              chiefComplaint: c.chiefComplaint,
              assessment: c.assessment,
              plan: c.plan,
              followUpInstructions: c.followUpInstructions,
              finalizedAt: c.finalizedAt!.toISOString(),
              version: c.version,
              diagnoses: c.diagnoses,
            }
          : null,
        /** True while the doctor has not finished, or has chosen not to release the summary. */
        summaryPending: !c,
        prescriptions: v.prescriptions,
      };
    });
  }

  @Get('prescriptions')
  @SelfAccess('self.records.read')
  async prescriptions(@CurrentAuth() auth: AuthContext) {
    const patientId = await this.patientId(auth);
    const rows = await this.prisma.prescription.findMany({
      where: { patientId, status: { in: ['FINALIZED', 'SUPERSEDED', 'CANCELLED'] }, finalizedAt: { not: null } },
      orderBy: { finalizedAt: 'desc' },
      take: 100,
      include: { ...PRESCRIPTION_INCLUDE, hospital: { select: { id: true, name: true } } },
    });
    return rows.map((p) => ({ ...toPrescriptionView(p), hospital: p.hospital }));
  }

  @Get('prescriptions/:id')
  @SelfAccess('self.records.read')
  async prescription(@CurrentAuth() auth: AuthContext, @Param('id', uuidPipe) id: string) {
    const patientId = await this.patientId(auth);
    const p = await this.prisma.prescription.findFirst({
      where: { id, patientId, finalizedAt: { not: null } },
      include: {
        ...PRESCRIPTION_INCLUDE,
        hospital: { select: { name: true, addressLine1: true, city: true, state: true, phone: true } },
        patient: { select: { globalPatientId: true, fullName: true, dateOfBirth: true, gender: true } },
        visit: { select: { visitNumber: true } },
      },
    });
    if (!p) throw Errors.notFound('Prescription');
    return { ...toPrescriptionView(p), hospital: p.hospital, patient: { ...p.patient, dateOfBirth: p.patient.dateOfBirth.toISOString().slice(0, 10) }, visit: p.visit, isFinal: p.status === 'FINALIZED' };
  }

  @Get('health-summary')
  @SelfAccess('self.records.read')
  @ApiOperation({ summary: 'My allergies and active conditions' })
  async summary(@CurrentAuth() auth: AuthContext) {
    const patientId = await this.patientId(auth);
    const [allergies, conditions] = await Promise.all([
      this.prisma.allergy.findMany({ where: { patientId, status: 'ACTIVE' }, select: { id: true, allergen: true, category: true, reaction: true, severity: true } }),
      this.prisma.medicalHistoryEntry.findMany({ where: { patientId, status: 'ACTIVE', type: 'CONDITION' }, select: { id: true, description: true, since: true } }),
    ]);
    return { allergies, conditions };
  }

  @Get('timeline')
  @SelfAccess('self.records.read')
  @ApiOperation({ summary: 'My journey: appointments, visits, released consultations and prescriptions' })
  async myTimeline(@CurrentAuth() auth: AuthContext) {
    return this.timeline.forPatient(await this.patientId(auth));
  }
}
