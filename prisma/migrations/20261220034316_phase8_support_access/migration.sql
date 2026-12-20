-- Phase 8: support access rules Prisma cannot express.

-- A decided grant records who decided and when; an approved grant also has an end time, and the
-- person approving is never the person who asked.
ALTER TABLE "support_access_grants" ADD CONSTRAINT "support_access_grants_state_chk" CHECK (
  ("status" = 'REQUESTED' AND "decidedAt" IS NULL AND "approvedById" IS NULL AND "expiresAt" IS NULL AND "revokedAt" IS NULL)
  OR ("status" = 'REJECTED' AND "decidedAt" IS NOT NULL AND "expiresAt" IS NULL)
  OR ("status" IN ('APPROVED', 'EXPIRED') AND "decidedAt" IS NOT NULL AND "approvedById" IS NOT NULL AND "expiresAt" IS NOT NULL AND "revokedAt" IS NULL)
  OR ("status" = 'REVOKED' AND "revokedAt" IS NOT NULL)
);
ALTER TABLE "support_access_grants" ADD CONSTRAINT "support_access_grants_not_self_chk" CHECK ("approvedById" IS NULL OR "approvedById" <> "requestedById");
ALTER TABLE "support_access_grants" ADD CONSTRAINT "support_access_grants_window_chk" CHECK ("expiresAt" IS NULL OR ("expiresAt" > "decidedAt" AND "expiresAt" <= "decidedAt" + INTERVAL '8 hours'));
ALTER TABLE "support_access_grants" ADD CONSTRAINT "support_access_grants_reason_chk" CHECK (length(btrim("reason")) >= 10);
ALTER TABLE "support_access_grants" ADD CONSTRAINT "support_access_grants_permissions_chk" CHECK (cardinality("permissions") BETWEEN 1 AND 20);

-- Grants are a record of who could see what: never deleted, and the request itself never rewritten.
CREATE OR REPLACE FUNCTION support_access_grants_guard() RETURNS trigger AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'support access grants cannot be deleted';
  END IF;
  IF NEW."hospitalId" <> OLD."hospitalId" OR NEW."requestedById" <> OLD."requestedById"
     OR NEW."reason" <> OLD."reason" OR NEW."requestedAt" <> OLD."requestedAt" THEN
    RAISE EXCEPTION 'a support access request cannot be rewritten';
  END IF;
  IF OLD."status" IN ('REJECTED', 'REVOKED', 'EXPIRED') THEN
    RAISE EXCEPTION 'a closed support access grant cannot change';
  END IF;
  IF OLD."status" = 'APPROVED' AND (NEW."status" NOT IN ('APPROVED', 'REVOKED', 'EXPIRED')
     OR NEW."permissions" <> OLD."permissions" OR NEW."expiresAt" <> OLD."expiresAt" OR NEW."approvedById" <> OLD."approvedById") THEN
    RAISE EXCEPTION 'an approved support access grant can only end';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER support_access_grants_guard
  BEFORE UPDATE OR DELETE ON "support_access_grants"
  FOR EACH ROW EXECUTE FUNCTION support_access_grants_guard();
