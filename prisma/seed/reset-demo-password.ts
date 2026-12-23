import type { PrismaClient } from '@prisma/client';
import { hash } from 'argon2';

/** Demo accounts only (…@lumio.local): one new password for all, unlocked, and signed out everywhere. */
export async function resetDemoPassword(prisma: PrismaClient): Promise<void> {
  const password = process.env.SEED_ADMIN_PASSWORD;
  if (!password || password.length < 12) throw new Error('Set SEED_ADMIN_PASSWORD (12+ characters)');
  const passwordHash = await hash(password, { type: 2, memoryCost: 19456, timeCost: 2, parallelism: 1 });
  const now = new Date();
  const demo = { email: { endsWith: '@lumio.local' } };
  const count = await prisma.$transaction(async (tx) => {
    const { count: users } = await tx.user.updateMany({ where: demo, data: { passwordHash, passwordChangedAt: now, failedLoginCount: 0, lockedUntil: null } });
    await tx.session.updateMany({ where: { user: demo, revokedAt: null }, data: { revokedAt: now, revokedReason: 'DEMO_PASSWORD_RESET' } });
    await tx.auditLog.create({ data: { actorType: 'SYSTEM', action: 'demo.password_reset', entityType: 'User', metadata: { accounts: users } } });
    return users;
  });
  if (count === 0) throw new Error('No demo accounts found. Run seed-demo.sh first.');
  console.log(`New password set for ${count} demo accounts.`);
}
