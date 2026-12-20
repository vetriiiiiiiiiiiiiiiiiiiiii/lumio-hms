-- CreateTable
CREATE TABLE "mfa_recovery_codes" (
    "id" UUID NOT NULL,
    "userId" UUID NOT NULL,
    "codeHash" TEXT NOT NULL,
    "usedAt" TIMESTAMPTZ(3),
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "mfa_recovery_codes_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "mfa_recovery_codes_codeHash_key" ON "mfa_recovery_codes"("codeHash");

-- CreateIndex
CREATE INDEX "mfa_recovery_codes_userId_idx" ON "mfa_recovery_codes"("userId");

-- AddForeignKey
ALTER TABLE "mfa_recovery_codes" ADD CONSTRAINT "mfa_recovery_codes_userId_fkey" FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- A code hash is a 64-character hex SHA-256; a used code can never be un-used.
ALTER TABLE "mfa_recovery_codes" ADD CONSTRAINT "mfa_recovery_codes_hash_chk" CHECK ("codeHash" ~ '^[0-9a-f]{64}$');
CREATE FUNCTION mfa_recovery_codes_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF OLD."usedAt" IS NOT NULL AND (NEW."usedAt" IS NULL OR NEW."usedAt" <> OLD."usedAt") THEN
    RAISE EXCEPTION 'a used recovery code cannot be changed';
  END IF;
  IF NEW."codeHash" <> OLD."codeHash" OR NEW."userId" <> OLD."userId" THEN
    RAISE EXCEPTION 'recovery codes cannot be rewritten';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER mfa_recovery_codes_guard BEFORE UPDATE ON "mfa_recovery_codes" FOR EACH ROW EXECUTE FUNCTION mfa_recovery_codes_guard();
