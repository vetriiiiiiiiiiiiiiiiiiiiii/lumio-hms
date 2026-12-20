-- AlterTable
ALTER TABLE "notification_templates" ADD COLUMN     "providerLanguage" TEXT,
ADD COLUMN     "providerParams" TEXT[] DEFAULT ARRAY[]::TEXT[],
ADD COLUMN     "providerTemplateId" TEXT;


ALTER TABLE "notification_templates" ADD CONSTRAINT "notification_templates_params_chk" CHECK (cardinality("providerParams") <= 10);
