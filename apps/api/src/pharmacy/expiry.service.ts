import { Inject, Injectable } from '@nestjs/common';
import type { ExpiryQuery } from '@lumio/validation';
import { APP_CONFIG, type AppConfig } from '../common/config/env';
import { PrismaService } from '../common/prisma/prisma.service';
import { num, requireAny, type ClinicalCtx } from '../clinical/context';
import { EmailProvider } from '../notifications/email.provider';
import { stockExpiryEmail } from '../notifications/auth-emails';
import { addDays, dateOnly, dateOnlyString, localDate, localMinute } from '../scheduling/time';
import { toMedicineView } from './inventory.service';

export type ExpiryStage = 'EXPIRED' | 'DAYS_30' | 'DAYS_90' | 'LATER';

/** A batch can be used up to and including its expiry date. */
export const daysLeft = (expiry: string, today: string) => Math.round((dateOnly(expiry).getTime() - dateOnly(today).getTime()) / 86_400_000);
export const expiryStage = (days: number): ExpiryStage => (days < 0 ? 'EXPIRED' : days <= 30 ? 'DAYS_30' : days <= 90 ? 'DAYS_90' : 'LATER');

/** Emails go out from 8 am hospital time. */
const SEND_FROM_MINUTE = 8 * 60;

/** Stock near or past its expiry date, and the emails about it. */
@Injectable()
export class ExpiryService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly email: EmailProvider,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
  ) {}

  private async rows(hospitalId: string, today: string, days: number) {
    const balances = await this.prisma.stockBalance.findMany({
      where: { warehouse: { hospitalId }, quantity: { gt: 0 }, batch: { expiryDate: { lte: dateOnly(addDays(today, days)) } } },
      include: { warehouse: { select: { id: true, name: true } }, batch: { include: { medicine: true, supplier: { select: { name: true } } } } },
      orderBy: [{ batch: { expiryDate: 'asc' } }, { batch: { batchNumber: 'asc' } }],
    });
    const trays = new Map((await this.prisma.medicineTray.findMany({ where: { hospitalId, medicineId: { in: balances.map((b) => b.batch.medicineId) } } })).map((t) => [`${t.warehouseId}:${t.medicineId}`, t.location]));
    return balances.map((b) => {
      const expiryDate = dateOnlyString(b.batch.expiryDate);
      const left = daysLeft(expiryDate, today);
      const m = toMedicineView(b.batch.medicine);
      return {
        batchId: b.batchId,
        batchNumber: b.batch.batchNumber,
        medicine: { id: m.id, code: m.code, label: m.label, unit: m.unit },
        warehouse: b.warehouse,
        tray: trays.get(`${b.warehouse.id}:${m.id}`) ?? null,
        supplier: b.batch.supplier?.name ?? null,
        expiryDate,
        daysLeft: left,
        stage: expiryStage(left),
        quantity: b.quantity,
        reserved: b.reserved,
        costValue: Math.round(b.quantity * num(b.batch.purchasePrice)! * 100) / 100,
      };
    });
  }

  async list(ctx: ClinicalCtx, q: ExpiryQuery) {
    requireAny(ctx, 'inventory.read');
    const h = await this.prisma.hospital.findUniqueOrThrow({ where: { id: ctx.scope.hospitalId }, select: { timezone: true } });
    const today = localDate(new Date(), h.timezone);
    // The summary always covers 90 days, whatever period is listed.
    const all = await this.rows(ctx.scope.hospitalId, today, Math.max(q.days, 90));
    const sum = (stage: ExpiryStage) => {
      const r = all.filter((x) => x.stage === stage);
      return { batches: r.length, costValue: Math.round(r.reduce((s, x) => s + x.costValue, 0) * 100) / 100 };
    };
    return { today, expired: sum('EXPIRED'), within30Days: sum('DAYS_30'), within90Days: sum('DAYS_90'), items: all.filter((x) => x.daysLeft <= q.days) };
  }

  /**
   * Emails everyone who may see the hospital's stock (pharmacist, stores, hospital admin) once per batch
   * and stage. A failed send leaves no row, so the next hourly run tries that person again.
   */
  async sweep(now = new Date()): Promise<{ emails: number; failed: number }> {
    const out = { emails: 0, failed: 0 };
    if (!this.email.configured) return out;
    const hospitals = await this.prisma.hospital.findMany({ where: { status: 'ACTIVE' }, select: { id: true, name: true, timezone: true } });
    for (const h of hospitals) {
      if (localMinute(now, h.timezone) < SEND_FROM_MINUTE) continue;
      // One line per batch, even when it is in two stores.
      const batches = new Map<string, Awaited<ReturnType<ExpiryService['rows']>>[number]>();
      for (const r of await this.rows(h.id, localDate(now, h.timezone), 90)) {
        const seen = batches.get(r.batchId);
        if (seen) seen.quantity += r.quantity;
        else batches.set(r.batchId, r);
      }
      if (!batches.size) continue;
      const people = await this.prisma.user.findMany({
        where: {
          status: 'ACTIVE',
          hospitalAccess: { some: { hospitalId: h.id, status: 'ACTIVE' } },
          roles: { some: { hospitalId: h.id, revokedAt: null, role: { permissions: { some: { permission: { code: 'inventory.read' } } } } } },
        },
        select: { id: true, email: true, fullName: true },
      });
      const told = new Set((await this.prisma.stockExpiryAlert.findMany({ where: { hospitalId: h.id, batchId: { in: [...batches.keys()] } } })).map((a) => `${a.userId}:${a.batchId}:${a.stage}`));
      for (const p of people) {
        // Reserved names (demo accounts such as x@lumio.local) can never receive mail; sending would only bounce.
        if (/\.(local|test|invalid|localhost)$/i.test(p.email)) continue;
        const fresh = [...batches.values()].filter((b) => !told.has(`${p.id}:${b.batchId}:${b.stage}`));
        if (!fresh.length) continue;
        const r = await this.email.send(stockExpiryEmail(p.email, p.fullName, h.name, fresh, this.config.STAFF_APP_URL));
        if (r.status !== 'SENT') {
          out.failed++;
          continue;
        }
        await this.prisma.stockExpiryAlert.createMany({ data: fresh.map((b) => ({ hospitalId: h.id, batchId: b.batchId, userId: p.id, stage: b.stage, sentAt: now })), skipDuplicates: true });
        out.emails++;
      }
    }
    return out;
  }
}
