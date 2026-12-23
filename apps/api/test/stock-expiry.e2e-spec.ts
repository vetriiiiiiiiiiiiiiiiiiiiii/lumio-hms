import { ExpiryService } from '../src/pharmacy/expiry.service';
import { addDays, zonedToUtc } from '../src/scheduling/time';
import { API, createTestApp, type TestContext } from './helpers/app';
import { createUser } from './helpers/factory';
import { actor, setupClinic, todayLocal, type Actor, type Clinic } from './helpers/scheduling';

/** Expiry list, and the emails to pharmacist, stores and hospital admin. */
describe('Stock expiry (e2e)', () => {
  let ctx: TestContext;
  let c: Clinic;
  let pharmacist: Actor;
  let stores: Actor;
  let admin: Actor;
  let nurse: Actor;
  let pharmacistB: Actor;
  let expiry: ExpiryService;
  let warehouseId: string;
  const batch: Record<string, string> = {};
  const day = (n: number) => addDays(todayLocal(), n);
  const url = (p: string) => `${API}/hospitals/${c.hospA.id}${p}`;
  const at = (n: number, minute: number) => zonedToUtc(day(n), minute, 'Asia/Kolkata');
  const role = async (code: string, hospitalId: string, mfa = false) => actor(ctx, await createUser(ctx.prisma, { hospitalRoles: [{ hospitalId, roles: [code] }], mfa }));
  const real = async (a: Actor, name: string) => {
    const email = `${name}.${Date.now()}@expiry-mail.example.com`;
    await ctx.prisma.user.update({ where: { id: a.user.id }, data: { email } });
    return email;
  };
  const mails = () => ctx.email.sent.filter((m) => m.template === 'stock_expiry');
  let to: Record<'pharmacist' | 'stores' | 'admin' | 'nurse' | 'b', string>;

  beforeAll(async () => {
    ctx = await createTestApp();
    expiry = ctx.app.get(ExpiryService);
    c = await setupClinic(ctx);
    // Only the people named here should be emailed; the clinic's own admins keep an undeliverable address.
    await ctx.prisma.user.updateMany({ where: { id: { in: [c.admin.user.id] } }, data: { email: `clinic.${Date.now()}@demo.local` } });
    [pharmacist, stores, admin, nurse, pharmacistB] = [await role('PHARMACIST', c.hospA.id), await role('INVENTORY_MANAGER', c.hospA.id), await role('HOSPITAL_ADMIN', c.hospA.id, true), await role('NURSE', c.hospA.id), await role('PHARMACIST', c.hospB.id)];
    to = { pharmacist: await real(pharmacist, 'ph'), stores: await real(stores, 'st'), admin: await real(admin, 'ad'), nurse: await real(nurse, 'nu'), b: await real(pharmacistB, 'b') };
    warehouseId = (await ctx.prisma.warehouse.create({ data: { hospitalId: c.hospA.id, code: 'PHX', name: 'Main pharmacy', type: 'PHARMACY' } })).id;
    const m = await ctx.prisma.medicine.create({ data: { hospitalId: c.hospA.id, code: 'EXP1', genericName: 'Paracetamol', strength: '500 mg', form: 'Tablet', unit: 'tablet', sellingPrice: 2 } });
    for (const [no, days, qty] of [['GONE', -2, 10], ['TODAY', 0, 4], ['SOON', 20, 5], ['NEXT', 60, 6], ['FAR', 200, 7], ['EMPTY', 5, 0]] as const) {
      const b = await ctx.prisma.medicineBatch.create({ data: { hospitalId: c.hospA.id, medicineId: m.id, batchNumber: no, expiryDate: new Date(`${day(days)}T00:00:00Z`), purchasePrice: 1.5, sellingPrice: 2 } });
      batch[no] = b.id;
      await ctx.prisma.stockBalance.create({ data: { warehouseId, batchId: b.id, quantity: qty } });
    }
  });
  afterAll(() => ctx.close());

  it('lists expired and expiring batches, soonest first, with their cost', async () => {
    const r = (await ctx.http().get(url('/inventory/expiry')).set(pharmacist.auth()).expect(200)).body;
    expect(r.items.map((i: { batchNumber: string; stage: string; daysLeft: number }) => [i.batchNumber, i.stage, i.daysLeft])).toEqual([['GONE', 'EXPIRED', -2], ['TODAY', 'DAYS_30', 0], ['SOON', 'DAYS_30', 20], ['NEXT', 'DAYS_90', 60]]);
    expect(r).toMatchObject({ expired: { batches: 1, costValue: 15 }, within30Days: { batches: 2, costValue: 13.5 }, within90Days: { batches: 1, costValue: 9 } });
    const short = (await ctx.http().get(url('/inventory/expiry?days=30')).set(admin.auth()).expect(200)).body;
    expect(short.items).toHaveLength(3);
    expect(short.within90Days.batches).toBe(1);
    await ctx.http().get(url('/inventory/expiry?days=0')).set(pharmacist.auth()).expect(400);
    await ctx.http().get(url('/inventory/expiry')).set(nurse.auth()).expect(403);
    await ctx.http().get(url('/inventory/expiry')).set(pharmacistB.auth()).expect(403);
  });

  it('waits until 8 am hospital time', async () => {
    await expiry.sweep(at(0, 7 * 60 + 59));
    expect(mails()).toHaveLength(0);
  });

  it('emails the pharmacist, stores and hospital admin of that hospital only, and retries a failed send', async () => {
    ctx.email.failures = 1;
    expect(await expiry.sweep(at(0, 9 * 60))).toEqual({ emails: 2, failed: 1 });
    expect(await expiry.sweep(at(0, 10 * 60))).toEqual({ emails: 1, failed: 0 });
    expect(mails().map((m) => m.to).sort()).toEqual([to.pharmacist, to.stores, to.admin].sort());
    const m = mails()[0]!;
    expect(m.subject).toContain('1 expired medicine batch');
    for (const no of ['GONE', 'TODAY', 'SOON', 'NEXT']) expect(m.text).toContain(`batch ${no},`);
    for (const no of ['FAR', 'EMPTY']) expect(m.text).not.toContain(no);
  });

  it('does not repeat itself, then writes again only when a batch reaches the next stage', async () => {
    expect(await expiry.sweep(at(1, 9 * 60))).toMatchObject({ emails: 3 }); // TODAY has now expired
    expect(mails().at(-1)!.text).toContain('batch TODAY,');
    expect(mails().at(-1)!.text).not.toContain('batch GONE,');
    expect(await expiry.sweep(at(1, 11 * 60))).toEqual({ emails: 0, failed: 0 });
  });

  it('stops mentioning a batch once it is written off, and records the write-off', async () => {
    const body = { warehouseId, batchId: batch.GONE, quantity: -10, kind: 'EXPIRED', reason: 'Expired stock destroyed' };
    await ctx.http().post(url('/inventory/adjustments')).set(pharmacist.auth()).send(body).expect(403);
    await ctx.http().post(url('/inventory/adjustments')).set(stores.auth()).send(body).expect(201);
    const r = (await ctx.http().get(url('/inventory/expiry')).set(admin.auth()).expect(200)).body;
    expect(r.expired.batches).toBe(0);
    expect(await ctx.prisma.stockTransaction.count({ where: { batchId: batch.GONE, type: 'WRITE_OFF', quantity: -10 } })).toBe(1);
  });

  it('leaves out people who lost the role', async () => {
    await ctx.prisma.userRole.updateMany({ where: { userId: stores.user.id }, data: { revokedAt: new Date() } });
    const before = mails().length;
    await expiry.sweep(at(25, 9 * 60)); // SOON has expired by then
    expect(mails().slice(before).map((m) => m.to).sort()).toEqual([to.pharmacist, to.admin].sort());
  });
});
