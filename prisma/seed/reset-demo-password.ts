import type { PrismaClient } from '@prisma/client';
import { hash } from 'argon2';

/**
 * Demo accounts only (…@lumio.local): unlocked and signed out everywhere. Hospital staff share one new password, which can be
 * handed out at a demonstration; the platform admin gets a different one, so that password never opens the whole platform.
 */
export async function resetDemoPassword(prisma: PrismaClient): Promise<void> {
  const password = process.env.SEED_ADMIN_PASSWORD;
  const platformPassword = process.env.SEED_PLATFORM_PASSWORD;
  if (!password || password.length < 12) throw new Error('Set SEED_ADMIN_PASSWORD (12+ characters)');
  if (!platformPassword || platformPassword.length < 12) throw new Error('Set SEED_PLATFORM_PASSWORD (12+ characters)');
  if (platformPassword === password) throw new Error('The platform password must differ from the staff password');
  const argon = { type: 2 as const, memoryCost: 19456, timeCost: 2, parallelism: 1 };
  const [staffHash, platformHash] = await Promise.all([hash(password, argon), hash(platformPassword, argon)]);
  const now = new Date();
  const demo = { email: { endsWith: '@lumio.local' } };
  const count = await prisma.$transaction(async (tx) => {
    const reset = { passwordChangedAt: now, failedLoginCount: 0, lockedUntil: null };
    const staff = await tx.user.updateMany({ where: { ...demo, userType: { not: 'PLATFORM' } }, data: { ...reset, passwordHash: staffHash } });
    const platform = await tx.user.updateMany({ where: { ...demo, userType: 'PLATFORM' }, data: { ...reset, passwordHash: platformHash } });
    const users = staff.count + platform.count;
    await tx.session.updateMany({ where: { user: demo, revokedAt: null }, data: { revokedAt: now, revokedReason: 'DEMO_PASSWORD_RESET' } });
    await tx.auditLog.create({ data: { actorType: 'SYSTEM', action: 'demo.password_reset', entityType: 'User', metadata: { accounts: users } } });
    return users;
  });
  if (count === 0) throw new Error('No demo accounts found. Run seed-demo.sh first.');
  console.log(`New password set for ${count} demo accounts.`);
}
