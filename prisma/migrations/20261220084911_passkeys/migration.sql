-- CreateEnum
CREATE TYPE "PasskeyCeremony" AS ENUM ('REGISTER', 'AUTHENTICATE', 'APP_SIGN_IN');

-- CreateTable
CREATE TABLE "passkey_credentials" (
    "id" UUID NOT NULL,
    "userId" UUID NOT NULL,
    "credentialId" TEXT NOT NULL,
    "publicKey" BYTEA NOT NULL,
    "counter" BIGINT NOT NULL DEFAULT 0,
    "transports" TEXT[],
    "deviceType" TEXT NOT NULL,
    "backedUp" BOOLEAN NOT NULL,
    "name" TEXT NOT NULL,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "lastUsedAt" TIMESTAMPTZ(3),

    CONSTRAINT "passkey_credentials_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "passkey_challenges" (
    "id" UUID NOT NULL,
    "userId" UUID NOT NULL,
    "ceremony" "PasskeyCeremony" NOT NULL,
    "challenge" TEXT NOT NULL,
    "mfaTokenHash" TEXT,
    "userCode" TEXT,
    "pollSecretHash" TEXT,
    "linkTokenHash" TEXT,
    "approvedAt" TIMESTAMPTZ(3),
    "usedAt" TIMESTAMPTZ(3),
    "expiresAt" TIMESTAMPTZ(3) NOT NULL,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "passkey_challenges_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "passkey_credentials_credentialId_key" ON "passkey_credentials"("credentialId");

-- CreateIndex
CREATE INDEX "passkey_credentials_userId_idx" ON "passkey_credentials"("userId");

-- CreateIndex
CREATE UNIQUE INDEX "passkey_challenges_linkTokenHash_key" ON "passkey_challenges"("linkTokenHash");

-- CreateIndex
CREATE INDEX "passkey_challenges_userId_createdAt_idx" ON "passkey_challenges"("userId", "createdAt");

-- AddForeignKey
ALTER TABLE "passkey_credentials" ADD CONSTRAINT "passkey_credentials_userId_fkey" FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "passkey_challenges" ADD CONSTRAINT "passkey_challenges_userId_fkey" FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "passkey_credentials" ADD CONSTRAINT "passkey_credentials_counter_chk" CHECK ("counter" >= 0);
ALTER TABLE "passkey_credentials" ADD CONSTRAINT "passkey_credentials_device_chk" CHECK ("deviceType" IN ('singleDevice', 'multiDevice'));
ALTER TABLE "passkey_challenges" ADD CONSTRAINT "passkey_challenges_expiry_chk" CHECK ("expiresAt" > "createdAt");
-- A challenge is used at most once (set once, never cleared).
CREATE FUNCTION passkey_challenges_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF OLD."usedAt" IS NOT NULL AND NEW."usedAt" IS DISTINCT FROM OLD."usedAt" THEN
    RAISE EXCEPTION 'a used passkey challenge cannot be reused' USING ERRCODE = 'check_violation';
  END IF;
  IF NEW."challenge" IS DISTINCT FROM OLD."challenge" OR NEW."userId" IS DISTINCT FROM OLD."userId" OR NEW."ceremony" IS DISTINCT FROM OLD."ceremony" THEN
    RAISE EXCEPTION 'passkey challenges cannot be rewritten' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER passkey_challenges_guard BEFORE UPDATE ON "passkey_challenges" FOR EACH ROW EXECUTE FUNCTION passkey_challenges_guard();
