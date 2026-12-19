import { Controller, Get, Param, ParseUUIDPipe } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { Public } from '../common/auth/decorators';
import { slotQuerySchema } from '@lumio/validation';
import { z } from 'zod';
import { Errors } from '../common/http/app-exception';
import { ApiZodQuery, ZodQuery } from '../common/http/zod';
import { PrismaService } from '../common/prisma/prisma.service';
import { BookingEngine } from '../scheduling/booking.engine';

const uuidPipe = new ParseUUIDPipe({ version: '4' });
const doctorQuery = z.object({ departmentId: z.uuid().optional() });

/**
 * Public hospital directory for the patient website (no login).
 * Returns only information a hospital publishes anyway: name, city, contact, departments.
 */
@ApiTags('directory')
@Controller('directory')
export class DirectoryController {
  constructor(
    private readonly prisma: PrismaService,
    private readonly engine: BookingEngine,
  ) {}

  @Get('hospitals')
  @Public()
  @ApiOperation({ summary: 'Active hospitals with their active departments' })
  hospitals() {
    return this.prisma.hospital.findMany({
      where: { status: 'ACTIVE' },
      orderBy: { name: 'asc' },
      select: {
        id: true,
        code: true,
        name: true,
        city: true,
        state: true,
        phone: true,
        email: true,
        addressLine1: true,
        departments: {
          where: { isActive: true, type: { in: ['CLINICAL', 'DIAGNOSTIC', 'PHARMACY'] } },
          orderBy: { name: 'asc' },
          select: { id: true, code: true, name: true, type: true },
        },
      },
    });
  }

  @Get('hospitals/:hospitalId/doctors')
  @Public()
  @ApiOperation({ summary: 'Doctors taking appointments at an active hospital (public profile only)' })
  @ApiZodQuery(doctorQuery)
  async doctors(@Param('hospitalId', uuidPipe) hospitalId: string, @ZodQuery(doctorQuery) q: z.output<typeof doctorQuery>) {
    const hospital = await this.prisma.hospital.findFirst({ where: { id: hospitalId, status: 'ACTIVE' }, select: { id: true } });
    if (!hospital) throw Errors.notFound('Hospital');
    const rows = await this.prisma.staff.findMany({
      where: {
        hospitalId,
        status: 'ACTIVE',
        user: { status: 'ACTIVE' },
        doctorProfile: { isAcceptingAppointments: true },
        ...(q.departmentId ? { departments: { some: { departmentId: q.departmentId } } } : {}),
      },
      select: {
        id: true,
        user: { select: { fullName: true } },
        doctorProfile: { select: { specialization: true, qualifications: true, bio: true, consultationFee: true } },
        departments: { where: { department: { isActive: true } }, select: { department: { select: { id: true, name: true } } } },
      },
      orderBy: { user: { fullName: 'asc' } },
    });
    return rows.map((r) => ({
      staffId: r.id,
      fullName: r.user.fullName,
      specialization: r.doctorProfile!.specialization,
      qualifications: r.doctorProfile!.qualifications,
      bio: r.doctorProfile!.bio,
      consultationFee: r.doctorProfile!.consultationFee?.toString() ?? null,
      departments: r.departments.map((d) => d.department),
    }));
  }

  @Get('hospitals/:hospitalId/doctors/:staffId/slots')
  @Public()
  @ApiOperation({ summary: 'Open slots for a doctor on a date (no patient information)' })
  @ApiZodQuery(slotQuerySchema)
  async slots(@Param('hospitalId', uuidPipe) hospitalId: string, @Param('staffId', uuidPipe) staffId: string, @ZodQuery(slotQuerySchema) q: z.output<typeof slotQuerySchema>) {
    const hospital = await this.prisma.hospital.findFirst({ where: { id: hospitalId, status: 'ACTIVE' }, select: { id: true } });
    if (!hospital) throw Errors.notFound('Hospital');
    const a = await this.engine.availability(hospitalId, staffId, q.date);
    return { ...a, slots: a.slots.map(({ startAt, endAt, departmentId, available, status }) => ({ startAt, endAt, departmentId, available, status })) };
  }
}
