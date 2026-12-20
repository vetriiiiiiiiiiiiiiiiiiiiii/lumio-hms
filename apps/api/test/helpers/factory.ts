import { randomUUID } from 'node:crypto';
import type { PrismaClient } from '@lumio/db';
import { hash } from 'argon2';
import { CryptoService } from '../../src/common/crypto/crypto.service';
import { generateTotpSecret, totp } from '../../src/common/crypto/totp';
import { loadConfig } from '../../src/common/config/env';
import { API, type TestContext } from './app';

export const TEST_PASSWORD = 'correct-horse-battery-staple';
let cachedHash: string | undefined;
const passwordHash = async () => (cachedHash ??= await hash(TEST_PASSWORD, { type: 2, memoryCost: 19456, timeCost: 2, parallelism: 1 }));
export const uniq = () => randomUUID().slice(0, 8).toUpperCase();

export async function createOrgWithHospitals(prisma: PrismaClient, count = 2) {
  const org = await prisma.organization.create({ data: { code: `ORG-${uniq()}`, name: 'Test Org' } });
  const hospitals = [];
  for (let i = 0; i < count; i++) {
    hospitals.push(await prisma.hospital.create({ data: { organizationId: org.id, code: `H-${uniq()}`, name: `Test Hospital ${i + 1}` } }));
  }
  return { org, hospitals };
}

export interface TestUser {
  id: string;
  email: string;
  totpSecret?: string;
}

/** Creates an ACTIVE user with roles. Pass `mfa: true` to pre-enrol TOTP (required for privileged roles). */
export async function createUser(
  prisma: PrismaClient,
  opts: {
    userType?: 'STAFF' | 'PLATFORM';
    hospitalRoles?: Array<{ hospitalId: string; roles: string[] }>;
    orgRoles?: Array<{ organizationId: string; roles: string[] }>;
    platformRoles?: string[];
    mfa?: boolean;
  },
): Promise<TestUser> {
  const email = `user-${uniq().toLowerCase()}@lumio.test`;
  const user = await prisma.user.create({
    data: { email, fullName: `Test ${email}`, userType: opts.userType ?? 'STAFF', status: 'ACTIVE', passwordHash: await passwordHash(), emailVerifiedAt: new Date() },
  });
  const roleId = async (code: string) => (await prisma.role.findUniqueOrThrow({ where: { code } })).id;
  for (const h of opts.hospitalRoles ?? []) {
    await prisma.userHospitalAccess.create({ data: { userId: user.id, hospitalId: h.hospitalId } });
    await prisma.staff.create({ data: { userId: user.id, hospitalId: h.hospitalId } });
    for (const r of h.roles) await prisma.userRole.create({ data: { userId: user.id, roleId: await roleId(r), hospitalId: h.hospitalId } });
  }
  for (const o of opts.orgRoles ?? []) {
    for (const r of o.roles) await prisma.userRole.create({ data: { userId: user.id, roleId: await roleId(r), organizationId: o.organizationId } });
  }
  for (const r of opts.platformRoles ?? []) await prisma.userRole.create({ data: { userId: user.id, roleId: await roleId(r) } });

  let totpSecret: string | undefined;
  if (opts.mfa) {
    totpSecret = generateTotpSecret();
    const crypto = new CryptoService(loadConfig());
    await prisma.mfaConfiguration.create({ data: { userId: user.id, secretEncrypted: crypto.encryptField(totpSecret), enabledAt: new Date() } });
  }
  return { id: user.id, email, totpSecret };
}

/** Full sign-in through the API (including the MFA step when enrolled). Returns tokens. */
export async function login(ctx: TestContext, user: TestUser, password = TEST_PASSWORD) {
  const res = await ctx.http().post(`${API}/auth/login`).send({ email: user.email, password });
  if (res.status !== 200) throw new Error(`login failed ${res.status} ${JSON.stringify(res.body)}`);
  if (!res.body.mfaRequired) return res.body as { accessToken: string; refreshToken: string; mfaEnrollmentRequired: boolean };
  if (!user.totpSecret) throw new Error('MFA required but no secret');
  // Test harness: clear replay marker so consecutive logins in one 30 s window work.
  await ctx.prisma.mfaConfiguration.update({ where: { userId: user.id }, data: { lastUsedStep: null } });
  const verify = await ctx.http().post(`${API}/auth/mfa/verify`).send({ challengeToken: res.body.challengeToken, code: totp(user.totpSecret) });
  if (verify.status !== 200) throw new Error(`mfa verify failed ${verify.status} ${JSON.stringify(verify.body)}`);
  return verify.body as { accessToken: string; refreshToken: string; mfaEnrollmentRequired: boolean };
}

export const bearer = (token: string) => ({ Authorization: `Bearer ${token}` });
