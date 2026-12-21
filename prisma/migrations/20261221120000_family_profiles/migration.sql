-- CreateEnum
CREATE TYPE "FamilyRelationship" AS ENUM ('SELF', 'SPOUSE', 'FATHER', 'MOTHER', 'SON', 'DAUGHTER', 'BROTHER', 'SISTER', 'GRANDPARENT', 'GRANDCHILD', 'OTHER');

-- DropIndex
DROP INDEX "patient_portal_accounts_userId_key";

-- AlterTable
ALTER TABLE "patient_portal_accounts" ADD COLUMN     "relationship" "FamilyRelationship" NOT NULL DEFAULT 'SELF';

-- CreateIndex
CREATE INDEX "patient_portal_accounts_userId_idx" ON "patient_portal_accounts"("userId");


-- Every account has exactly one SELF profile at most (the account holder).
CREATE UNIQUE INDEX "patient_portal_accounts_one_self" ON "patient_portal_accounts"("userId") WHERE "relationship" = 'SELF';

-- At most 3 profiles per account (the holder and family members sharing its mobile number).
-- The account's row is locked first, so two profiles added at the same moment cannot both pass.
CREATE FUNCTION "patient_portal_accounts_limit"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  PERFORM 1 FROM "users" WHERE "id" = NEW."userId" FOR UPDATE;
  IF (SELECT count(*) FROM "patient_portal_accounts" WHERE "userId" = NEW."userId" AND "id" <> NEW."id") >= 3 THEN
    RAISE EXCEPTION 'An account can hold at most 3 patient profiles' USING ERRCODE = 'check_violation', CONSTRAINT = 'patient_portal_accounts_max_3';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER "patient_portal_accounts_limit" BEFORE INSERT OR UPDATE OF "userId" ON "patient_portal_accounts"
  FOR EACH ROW EXECUTE FUNCTION "patient_portal_accounts_limit"();
