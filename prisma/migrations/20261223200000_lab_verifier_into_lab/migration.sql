-- Checking and releasing results now belongs to the Laboratory Staff role; the separate verifier role is gone.
-- Everyone who held it becomes Laboratory Staff at the same hospital. No-op on a new database (roles are seeded later).
UPDATE "user_roles" v SET "revokedAt" = now()
 WHERE v."revokedAt" IS NULL
   AND v."roleId" = (SELECT id FROM "roles" WHERE code = 'LAB_VERIFIER')
   AND EXISTS (SELECT 1 FROM "user_roles" t JOIN "roles" r ON r.id = t."roleId" AND r.code = 'LAB_TECHNICIAN'
                WHERE t."userId" = v."userId" AND t."hospitalId" = v."hospitalId" AND t."revokedAt" IS NULL);
UPDATE "user_roles" SET "roleId" = (SELECT id FROM "roles" WHERE code = 'LAB_TECHNICIAN')
 WHERE "roleId" = (SELECT id FROM "roles" WHERE code = 'LAB_VERIFIER')
   AND EXISTS (SELECT 1 FROM "roles" WHERE code = 'LAB_TECHNICIAN');
DELETE FROM "roles" WHERE code = 'LAB_VERIFIER';
-- The demo verifier logins are no longer needed.
UPDATE "users" SET status = 'DISABLED' WHERE email LIKE 'lab.verifier.%@lumio.local';
UPDATE "sessions" SET "revokedAt" = now(), "revokedReason" = 'ACCOUNT_DISABLED'
 WHERE "revokedAt" IS NULL AND "userId" IN (SELECT id FROM "users" WHERE email LIKE 'lab.verifier.%@lumio.local');
