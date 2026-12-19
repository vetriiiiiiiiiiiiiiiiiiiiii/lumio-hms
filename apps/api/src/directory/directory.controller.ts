import { Controller, Get } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { Public } from '../common/auth/decorators';
import { PrismaService } from '../common/prisma/prisma.service';

/**
 * Public hospital directory for the patient website (no login).
 * Returns only information a hospital publishes anyway: name, city, contact, departments.
 */
@ApiTags('directory')
@Controller('directory')
export class DirectoryController {
  constructor(private readonly prisma: PrismaService) {}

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
}
