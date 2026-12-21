import { portalProfileWhere } from '../common/auth/portal-profile';
import { Controller, Get, Param, ParseUUIDPipe } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { CurrentAuth, SelfAccess } from '../common/auth/decorators';
import { Errors } from '../common/http/app-exception';
import type { AuthContext } from '../common/http/request-context';
import { PrismaService } from '../common/prisma/prisma.service';
import { BillingService } from './billing.service';

const uuidPipe = new ParseUUIDPipe({ version: '4' });

/** A patient's own finalized bills, payments and refunds (drafts are never shown). */
@ApiTags('patient portal')
@ApiBearerAuth()
@Controller('patients/me')
export class PortalBillingController {
  constructor(
    private readonly prisma: PrismaService,
    private readonly billing: BillingService,
  ) {}

  private async patientId(auth: AuthContext) {
    const account = await this.prisma.patientPortalAccount.findFirst({ where: portalProfileWhere(auth), select: { patientId: true } });
    if (!account) throw Errors.notFound('Patient profile');
    return account.patientId;
  }

  @Get('invoices')
  @SelfAccess('self.billing.read')
  @ApiOperation({ summary: 'My bills and payments' })
  async invoices(@CurrentAuth() auth: AuthContext) {
    return this.billing.portalInvoices(await this.patientId(auth));
  }

  @Get('invoices/:id')
  @SelfAccess('self.billing.read')
  async invoice(@Param('id', uuidPipe) id: string, @CurrentAuth() auth: AuthContext) {
    return this.billing.portalInvoice(await this.patientId(auth), id);
  }
}
