import { Injectable } from '@nestjs/common';
import { Prisma } from '@lumio/db';
import { Errors } from '../common/http/app-exception';
import { PrismaService } from '../common/prisma/prisma.service';
import { pct, reportRange, round1, type ReportRange } from './report-range';

const n = (v: unknown) => (v === null || v === undefined ? 0 : Number(v));
const money = (v: unknown) => Math.round(n(v) * 100) / 100;

/**
 * Hospital dashboard. Every figure is a query over this hospital's own records for the range;
 * nothing is estimated or filled in. Sections a department filter cannot apply to say so.
 */
@Injectable()
export class ReportsService {
  constructor(private readonly prisma: PrismaService) {}

  private async range(hospitalId: string, q: { from?: string; to?: string; departmentId?: string }) {
    const h = await this.prisma.hospital.findUniqueOrThrow({ where: { id: hospitalId }, select: { timezone: true } });
    if (q.departmentId && !(await this.prisma.department.findFirst({ where: { id: q.departmentId, hospitalId }, select: { id: true } }))) {
      throw Errors.notFound('Department');
    }
    return reportRange(q, h.timezone);
  }

  async dashboard(hospitalId: string, q: { from?: string; to?: string; departmentId?: string }) {
    const r = await this.range(hospitalId, q);
    const dept = q.departmentId ?? null;
    const [patients, appointments, departments, revenue, pharmacy, lab, radiology, ipd, voice, daily] = await Promise.all([
      this.patients(hospitalId, r, dept),
      this.appointments(hospitalId, r, dept),
      this.departments(hospitalId, r),
      this.revenue(hospitalId, r, dept),
      this.pharmacy(hospitalId, r),
      this.lab(hospitalId, r, dept),
      this.radiology(hospitalId, r, dept),
      this.ipd(hospitalId, r, dept),
      this.voice(hospitalId, r),
      this.daily(hospitalId, r, dept),
    ]);
    return {
      range: { from: r.from, to: r.to, timeZone: r.timeZone, departmentId: dept },
      notFilteredByDepartment: dept ? ['patients.newRegistrations', 'pharmacy', 'ipd.beds', 'voice'] : [],
      patients,
      appointments,
      departments,
      revenue,
      pharmacy,
      lab,
      radiology,
      ipd,
      voice,
      daily,
    };
  }

  private deptVisit(dept: string | null, alias = 'v') {
    return dept ? Prisma.sql`AND ${Prisma.raw(`${alias}."departmentId"`)} = ${dept}::uuid` : Prisma.empty;
  }

  private async patients(hospitalId: string, r: ReportRange, dept: string | null) {
    const [newRegistrations, seen, registeredHere] = await Promise.all([
      this.prisma.patient.count({ where: { registeredAtHospitalId: hospitalId, createdAt: { gte: r.start, lt: r.end }, status: { not: 'MERGED' } } }),
      this.prisma.$queryRaw<{ c: bigint }[]>`
        SELECT COUNT(DISTINCT v."patientId") AS c FROM "visits" v
         WHERE v."hospitalId" = ${hospitalId}::uuid AND v."checkedInAt" >= ${r.start} AND v."checkedInAt" < ${r.end}
           AND v."status" <> 'CANCELLED' ${this.deptVisit(dept)}`,
      this.prisma.patient.count({ where: { registeredAtHospitalId: hospitalId, status: { not: 'MERGED' } } }),
    ]);
    return { newRegistrations, patientsSeen: n(seen[0]?.c), registeredHereTotal: registeredHere };
  }

  private async appointments(hospitalId: string, r: ReportRange, dept: string | null) {
    const where: Prisma.AppointmentWhereInput = { hospitalId, startAt: { gte: r.start, lt: r.end }, ...(dept ? { departmentId: dept } : {}) };
    const [byStatus, bySource, consultations, walkIns] = await Promise.all([
      this.prisma.appointment.groupBy({ by: ['status'], where, _count: { _all: true } }),
      this.prisma.appointment.groupBy({ by: ['source'], where: { ...where, status: { not: 'RESCHEDULED' } }, _count: { _all: true } }),
      this.prisma.consultation.count({ where: { hospitalId, status: 'FINALIZED', finalizedAt: { gte: r.start, lt: r.end }, ...(dept ? { visit: { departmentId: dept } } : {}) } }),
      this.prisma.visit.count({ where: { hospitalId, type: 'OPD', appointmentId: null, checkedInAt: { gte: r.start, lt: r.end }, ...(dept ? { departmentId: dept } : {}) } }),
    ]);
    const s = (k: string) => byStatus.find((x) => x.status === k)?._count._all ?? 0;
    // A rescheduled appointment is replaced by a new one, so it is not counted twice.
    const total = byStatus.reduce((a, x) => a + (x.status === 'RESCHEDULED' ? 0 : x._count._all), 0);
    const closed = s('COMPLETED') + s('NO_SHOW');
    return {
      total,
      byStatus: Object.fromEntries(byStatus.map((x) => [x.status, x._count._all])),
      bySource: Object.fromEntries(bySource.map((x) => [x.source, x._count._all])),
      completed: s('COMPLETED'),
      cancelled: s('CANCELLED'),
      noShows: s('NO_SHOW'),
      rescheduled: s('RESCHEDULED'),
      noShowRatePct: pct(s('NO_SHOW'), closed),
      cancellationRatePct: pct(s('CANCELLED'), total),
      consultationsCompleted: consultations,
      walkInVisitsWithoutAppointment: walkIns,
    };
  }

  private async departments(hospitalId: string, r: ReportRange) {
    const rows = await this.prisma.$queryRaw<{ id: string; name: string; appointments: bigint; visits: bigint; completed: bigint; admissions: bigint }[]>`
      SELECT d."id", d."name",
        (SELECT COUNT(*) FROM "appointments" a WHERE a."departmentId" = d."id" AND a."startAt" >= ${r.start} AND a."startAt" < ${r.end} AND a."status" <> 'RESCHEDULED') AS appointments,
        (SELECT COUNT(*) FROM "visits" v WHERE v."departmentId" = d."id" AND v."type" = 'OPD' AND v."checkedInAt" >= ${r.start} AND v."checkedInAt" < ${r.end} AND v."status" <> 'CANCELLED') AS visits,
        (SELECT COUNT(*) FROM "visits" v WHERE v."departmentId" = d."id" AND v."type" = 'OPD' AND v."status" = 'COMPLETED' AND v."checkedInAt" >= ${r.start} AND v."checkedInAt" < ${r.end}) AS completed,
        (SELECT COUNT(*) FROM "admissions" ad WHERE ad."departmentId" = d."id" AND ad."admittedAt" >= ${r.start} AND ad."admittedAt" < ${r.end}) AS admissions
      FROM "departments" d WHERE d."hospitalId" = ${hospitalId}::uuid ORDER BY d."name"`;
    return rows
      .map((x) => ({ departmentId: x.id, name: x.name, appointments: n(x.appointments), visits: n(x.visits), completedVisits: n(x.completed), admissions: n(x.admissions) }))
      .filter((x) => x.appointments + x.visits + x.admissions > 0);
  }

  private async revenue(hospitalId: string, r: ReportRange, dept: string | null) {
    const inv = dept ? Prisma.sql`AND EXISTS (SELECT 1 FROM "visits" v WHERE v."id" = i."visitId" AND v."departmentId" = ${dept}::uuid)` : Prisma.empty;
    const [payments, refunds, invoiced, outstanding] = await Promise.all([
      this.prisma.$queryRaw<{ method: string; amount: Prisma.Decimal; c: bigint }[]>`
        SELECT p."method", SUM(p."amount") AS amount, COUNT(*) AS c FROM "payments" p JOIN "invoices" i ON i."id" = p."invoiceId"
         WHERE p."hospitalId" = ${hospitalId}::uuid AND p."receivedAt" >= ${r.start} AND p."receivedAt" < ${r.end} ${inv} GROUP BY p."method" ORDER BY p."method"`,
      this.prisma.$queryRaw<{ amount: Prisma.Decimal | null; c: bigint }[]>`
        SELECT SUM(f."amount") AS amount, COUNT(*) AS c FROM "refunds" f JOIN "invoices" i ON i."id" = f."invoiceId"
         WHERE f."hospitalId" = ${hospitalId}::uuid AND f."createdAt" >= ${r.start} AND f."createdAt" < ${r.end} ${inv}`,
      this.prisma.$queryRaw<{ total: Prisma.Decimal | null; discounts: Prisma.Decimal | null; c: bigint }[]>`
        SELECT SUM(i."total") AS total, SUM(i."discountTotal") AS discounts, COUNT(*) AS c FROM "invoices" i
         WHERE i."hospitalId" = ${hospitalId}::uuid AND i."status" = 'FINALIZED' AND i."finalizedAt" >= ${r.start} AND i."finalizedAt" < ${r.end} ${inv}`,
      this.prisma.$queryRaw<{ amount: Prisma.Decimal | null; c: bigint }[]>`
        SELECT SUM(i."total" - i."amountPaid" + i."amountRefunded") AS amount, COUNT(*) AS c FROM "invoices" i
         WHERE i."hospitalId" = ${hospitalId}::uuid AND i."status" = 'FINALIZED' AND i."total" - i."amountPaid" + i."amountRefunded" > 0 ${inv}`,
    ]);
    const collected = payments.reduce((a, p) => a + Math.round(n(p.amount) * 100), 0);
    const refunded = Math.round(n(refunds[0]?.amount) * 100);
    return {
      collected: collected / 100,
      refunded: refunded / 100,
      net: (collected - refunded) / 100,
      byMethod: payments.map((p) => ({ method: p.method, count: n(p.c), amount: money(p.amount) })),
      invoicesFinalized: n(invoiced[0]?.c),
      invoiced: money(invoiced[0]?.total),
      discounts: money(invoiced[0]?.discounts),
      outstanding: money(outstanding[0]?.amount),
      outstandingInvoices: n(outstanding[0]?.c),
    };
  }

  private async pharmacy(hospitalId: string, r: ReportRange) {
    const [sales, dispensed, low, batches] = await Promise.all([
      this.prisma.$queryRaw<{ amount: Prisma.Decimal | null; c: bigint }[]>`
        SELECT SUM(it."lineTotal") AS amount, COUNT(*) AS c FROM "invoice_items" it JOIN "invoices" i ON i."id" = it."invoiceId"
         WHERE i."hospitalId" = ${hospitalId}::uuid AND i."status" = 'FINALIZED' AND it."active" AND it."sourceType" = 'MEDICINE'
           AND i."finalizedAt" >= ${r.start} AND i."finalizedAt" < ${r.end}`,
      this.prisma.dispensation.count({ where: { hospitalId, status: 'DISPENSED', dispensedAt: { gte: r.start, lt: r.end } } }),
      this.prisma.$queryRaw<{ c: bigint }[]>`
        SELECT COUNT(*) AS c FROM (
          SELECT m."id" FROM "medicines" m
            LEFT JOIN "medicine_batches" b ON b."medicineId" = m."id" AND b."expiryDate" >= CURRENT_DATE
            LEFT JOIN "stock_balances" s ON s."batchId" = b."id"
           WHERE m."hospitalId" = ${hospitalId}::uuid AND m."isActive" AND m."reorderLevel" > 0
           GROUP BY m."id", m."reorderLevel"
          HAVING COALESCE(SUM(s."quantity" - s."reserved"), 0) <= m."reorderLevel") x`,
      this.prisma.$queryRaw<{ expiring: bigint; expired: bigint }[]>`
        SELECT COUNT(*) FILTER (WHERE b."expiryDate" >= CURRENT_DATE AND b."expiryDate" <= CURRENT_DATE + 90) AS expiring,
               COUNT(*) FILTER (WHERE b."expiryDate" < CURRENT_DATE) AS expired
          FROM "medicine_batches" b
         WHERE b."hospitalId" = ${hospitalId}::uuid AND EXISTS (SELECT 1 FROM "stock_balances" s WHERE s."batchId" = b."id" AND s."quantity" > 0)`,
    ]);
    return {
      sales: money(sales[0]?.amount),
      medicineLines: n(sales[0]?.c),
      prescriptionsDispensed: dispensed,
      lowStockMedicines: n(low[0]?.c),
      batchesExpiringIn90Days: n(batches[0]?.expiring),
      expiredBatchesInStock: n(batches[0]?.expired),
    };
  }

  private async lab(hospitalId: string, r: ReportRange, dept: string | null) {
    const d = dept ? Prisma.sql`AND EXISTS (SELECT 1 FROM "visits" v WHERE v."id" = o."visitId" AND v."departmentId" = ${dept}::uuid)` : Prisma.empty;
    const [done, open] = await Promise.all([
      this.prisma.$queryRaw<{ c: bigint; avg: number | null; median: number | null }[]>`
        SELECT COUNT(*) AS c,
               AVG(EXTRACT(EPOCH FROM (it."releasedAt" - it."createdAt")) / 3600) AS avg,
               PERCENTILE_CONT(0.5) WITHIN GROUP (ORDER BY EXTRACT(EPOCH FROM (it."releasedAt" - it."createdAt")) / 3600) AS median
          FROM "lab_order_items" it JOIN "lab_orders" o ON o."id" = it."orderId"
         WHERE o."hospitalId" = ${hospitalId}::uuid AND it."releasedAt" >= ${r.start} AND it."releasedAt" < ${r.end} ${d}`,
      this.prisma.$queryRaw<{ c: bigint }[]>`
        SELECT COUNT(*) AS c FROM "lab_order_items" it JOIN "lab_orders" o ON o."id" = it."orderId"
         WHERE o."hospitalId" = ${hospitalId}::uuid AND it."status" NOT IN ('RELEASED', 'CANCELLED') ${d}`,
    ]);
    return { testsReleased: n(done[0]?.c), averageTurnaroundHours: round1(done[0]?.avg), medianTurnaroundHours: round1(done[0]?.median), testsInProgress: n(open[0]?.c) };
  }

  private async radiology(hospitalId: string, r: ReportRange, dept: string | null) {
    const d = dept ? Prisma.sql`AND EXISTS (SELECT 1 FROM "visits" v WHERE v."id" = o."visitId" AND v."departmentId" = ${dept}::uuid)` : Prisma.empty;
    const [done, open] = await Promise.all([
      this.prisma.$queryRaw<{ c: bigint; avg: number | null; median: number | null }[]>`
        SELECT COUNT(*) AS c,
               AVG(EXTRACT(EPOCH FROM (o."verifiedAt" - o."createdAt")) / 3600) AS avg,
               PERCENTILE_CONT(0.5) WITHIN GROUP (ORDER BY EXTRACT(EPOCH FROM (o."verifiedAt" - o."createdAt")) / 3600) AS median
          FROM "radiology_orders" o
         WHERE o."hospitalId" = ${hospitalId}::uuid AND o."verifiedAt" >= ${r.start} AND o."verifiedAt" < ${r.end} ${d}`,
      this.prisma.$queryRaw<{ c: bigint }[]>`
        SELECT COUNT(*) AS c FROM "radiology_orders" o
         WHERE o."hospitalId" = ${hospitalId}::uuid AND o."verifiedAt" IS NULL AND o."cancelledAt" IS NULL ${d}`,
    ]);
    return { reportsVerified: n(done[0]?.c), averageTurnaroundHours: round1(done[0]?.avg), medianTurnaroundHours: round1(done[0]?.median), studiesInProgress: n(open[0]?.c) };
  }

  private async ipd(hospitalId: string, r: ReportRange, dept: string | null) {
    const dw = dept ? { departmentId: dept } : {};
    const [beds, occupied, inpatients, admitted, discharged] = await Promise.all([
      this.prisma.bed.count({ where: { hospitalId, isActive: true } }),
      this.prisma.bed.count({ where: { hospitalId, isActive: true, status: 'OCCUPIED' } }),
      this.prisma.admission.count({ where: { hospitalId, status: { in: ['ADMITTED', 'DISCHARGE_APPROVED'] }, ...dw } }),
      this.prisma.admission.count({ where: { hospitalId, admittedAt: { gte: r.start, lt: r.end }, ...dw } }),
      this.prisma.$queryRaw<{ c: bigint; alos: number | null }[]>`
        SELECT COUNT(*) AS c, AVG(EXTRACT(EPOCH FROM (a."dischargedAt" - a."admittedAt")) / 86400) AS alos FROM "admissions" a
         WHERE a."hospitalId" = ${hospitalId}::uuid AND a."dischargedAt" >= ${r.start} AND a."dischargedAt" < ${r.end}
           ${dept ? Prisma.sql`AND a."departmentId" = ${dept}::uuid` : Prisma.empty}`,
    ]);
    return {
      beds,
      occupiedBeds: occupied,
      occupancyPct: pct(occupied, beds),
      currentInpatients: inpatients,
      admissions: admitted,
      discharges: n(discharged[0]?.c),
      averageLengthOfStayDays: round1(discharged[0]?.alos),
    };
  }

  private async voice(hospitalId: string, r: ReportRange) {
    const where = { hospitalId, startedAt: { gte: r.start, lt: r.end } };
    const [byOutcome, inbound, total] = await Promise.all([
      this.prisma.voiceCall.groupBy({ by: ['outcome'], where, _count: { _all: true } }),
      this.prisma.voiceCall.count({ where: { ...where, direction: 'INBOUND' } }),
      this.prisma.voiceCall.count({ where }),
    ]);
    const o = (k: string) => byOutcome.find((x) => x.outcome === k)?._count._all ?? 0;
    return {
      calls: total,
      bookings: o('BOOKED'),
      bookingConversionPct: pct(o('BOOKED'), inbound),
      humanTransferRatePct: pct(o('TRANSFERRED') + o('EMERGENCY_ESCALATED'), total),
      failedCallRatePct: pct(o('FAILED'), total),
    };
  }

  private async daily(hospitalId: string, r: ReportRange, dept: string | null) {
    const tz = r.timeZone;
    const [appts, visits, pays] = await Promise.all([
      this.prisma.$queryRaw<{ day: Date; c: bigint }[]>`
        SELECT (a."startAt" AT TIME ZONE ${tz})::date AS day, COUNT(*) AS c FROM "appointments" a
         WHERE a."hospitalId" = ${hospitalId}::uuid AND a."startAt" >= ${r.start} AND a."startAt" < ${r.end} AND a."status" <> 'RESCHEDULED'
           ${dept ? Prisma.sql`AND a."departmentId" = ${dept}::uuid` : Prisma.empty} GROUP BY 1`,
      this.prisma.$queryRaw<{ day: Date; c: bigint }[]>`
        SELECT (v."checkedInAt" AT TIME ZONE ${tz})::date AS day, COUNT(*) AS c FROM "visits" v
         WHERE v."hospitalId" = ${hospitalId}::uuid AND v."type" = 'OPD' AND v."status" <> 'CANCELLED' AND v."checkedInAt" >= ${r.start} AND v."checkedInAt" < ${r.end}
           ${this.deptVisit(dept)} GROUP BY 1`,
      this.prisma.$queryRaw<{ day: Date; amount: Prisma.Decimal }[]>`
        SELECT (p."receivedAt" AT TIME ZONE ${tz})::date AS day, SUM(p."amount") AS amount FROM "payments" p JOIN "invoices" i ON i."id" = p."invoiceId"
         WHERE p."hospitalId" = ${hospitalId}::uuid AND p."receivedAt" >= ${r.start} AND p."receivedAt" < ${r.end}
           ${dept ? Prisma.sql`AND EXISTS (SELECT 1 FROM "visits" v WHERE v."id" = i."visitId" AND v."departmentId" = ${dept}::uuid)` : Prisma.empty} GROUP BY 1`,
    ]);
    const key = (d: Date) => d.toISOString().slice(0, 10);
    const a = new Map(appts.map((x) => [key(x.day), n(x.c)]));
    const v = new Map(visits.map((x) => [key(x.day), n(x.c)]));
    const p = new Map(pays.map((x) => [key(x.day), money(x.amount)]));
    return r.days.map((day) => ({ date: day, appointments: a.get(day) ?? 0, visits: v.get(day) ?? 0, collected: p.get(day) ?? 0 }));
  }

  /** Who did how much in this hospital, from the audit log (actions, not content). */
  async staffActivity(hospitalId: string, q: { from?: string; to?: string }) {
    const r = await this.range(hospitalId, q);
    const rows = await this.prisma.$queryRaw<{ userId: string; fullName: string | null; email: string; actions: bigint; denied: bigint; lastAt: Date; top: string | null }[]>`
      SELECT a."actorUserId" AS "userId", u."fullName", u."email",
             COUNT(*) AS actions, COUNT(*) FILTER (WHERE a."outcome" <> 'SUCCESS') AS denied, MAX(a."occurredAt") AS "lastAt",
             MODE() WITHIN GROUP (ORDER BY a."action") AS top
        FROM "audit_logs" a JOIN "users" u ON u."id" = a."actorUserId"
       WHERE a."hospitalId" = ${hospitalId}::uuid AND a."actorType" = 'USER' AND a."occurredAt" >= ${r.start} AND a."occurredAt" < ${r.end}
       GROUP BY a."actorUserId", u."fullName", u."email" ORDER BY actions DESC LIMIT 200`;
    return {
      range: { from: r.from, to: r.to, timeZone: r.timeZone },
      staff: rows.map((x) => ({ userId: x.userId, name: x.fullName ?? x.email, actions: n(x.actions), deniedOrFailed: n(x.denied), lastActionAt: x.lastAt, mostFrequentAction: x.top })),
    };
  }
}
