-- Inpatient visits are not in the OPD queue and carry token 0; OPD visits keep tokens from 1.
ALTER TABLE "visits" DROP CONSTRAINT "visits_token_chk";
ALTER TABLE "visits" ADD CONSTRAINT "visits_token_chk" CHECK (("type" = 'OPD' AND "tokenNumber" >= 1) OR ("type" <> 'OPD' AND "tokenNumber" = 0));
