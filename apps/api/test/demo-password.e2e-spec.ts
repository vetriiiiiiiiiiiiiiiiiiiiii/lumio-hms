import { verify } from 'argon2';
import { resetDemoPassword } from '../../../prisma/seed/reset-demo-password';
import { createTestApp, type TestContext } from './helpers/app';

/** The staff demo password is handed out at demonstrations, so it must never open the platform admin or a real account. */
describe('Demo password reset (e2e)', () => {
  let ctx: TestContext;
  const keep = { a: process.env.SEED_ADMIN_PASSWORD, p: process.env.SEED_PLATFORM_PASSWORD };
  const staffPw = 'staff-demo-password-1';
  const platformPw = 'platform-demo-password-1';
  beforeAll(async () => { ctx = await createTestApp(); });
  afterAll(async () => {
    for (const [k, v] of [['SEED_ADMIN_PASSWORD', keep.a], ['SEED_PLATFORM_PASSWORD', keep.p]] as const) if (v === undefined) delete process.env[k]; else process.env[k] = v;
    await ctx.close();
  });

  it('gives staff and the platform admin different passwords and leaves real accounts alone', async () => {
    const mk = (email: string, userType: 'STAFF' | 'PLATFORM') => ctx.prisma.user.create({ data: { email, fullName: 'Demo Person', userType, status: 'ACTIVE', passwordHash: 'unchanged' } });
    const [staff, platform, real] = [await mk('pw.staff@lumio.local', 'STAFF'), await mk('pw.super@lumio.local', 'PLATFORM'), await mk('pw.real@example.com', 'STAFF')];
    process.env.SEED_ADMIN_PASSWORD = staffPw;
    process.env.SEED_PLATFORM_PASSWORD = staffPw;
    await expect(resetDemoPassword(ctx.prisma)).rejects.toThrow('must differ');
    process.env.SEED_PLATFORM_PASSWORD = platformPw;
    await resetDemoPassword(ctx.prisma);
    const hashOf = async (id: string) => (await ctx.prisma.user.findUniqueOrThrow({ where: { id } })).passwordHash!;
    expect(await verify(await hashOf(staff.id), staffPw)).toBe(true);
    expect(await verify(await hashOf(platform.id), staffPw)).toBe(false);
    expect(await verify(await hashOf(platform.id), platformPw)).toBe(true);
    expect(await hashOf(real.id)).toBe('unchanged');
  });
});
