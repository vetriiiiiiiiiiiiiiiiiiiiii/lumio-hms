import type { Prisma } from '@lumio/db';
import { HEALTH_CONDITIONS, type HealthAnswers } from '@lumio/validation';

type Db = Prisma.TransactionClient;
const INCLUDE = { updatedBy: { select: { fullName: true } } } as const;

/** Replaces the patient's answers as a whole; the caller audits it (without the answers). */
export async function saveHealthProfile(tx: Db, patientId: string, a: HealthAnswers, by: { userId: string; via: 'PATIENT' | 'STAFF' }) {
  const seen = new Set<string>();
  const data = {
    bloodGroup: a.bloodGroup ?? null,
    hasAllergies: a.hasAllergies ?? null,
    allergies: a.allergies.filter((x) => !seen.has(x.toLowerCase()) && seen.add(x.toLowerCase())),
    conditions: a.conditions,
    otherConditions: a.otherConditions ?? null,
    currentMedicines: a.currentMedicines ?? null,
    pastSurgeries: a.pastSurgeries ?? null,
    familyHistory: a.familyHistory ?? null,
    pregnant: a.pregnant ?? null,
    tobacco: a.tobacco ?? null,
    alcohol: a.alcohol ?? null,
    answeredVia: by.via,
    updatedById: by.userId,
  };
  return healthView(await tx.patientHealthProfile.upsert({ where: { patientId }, create: { patientId, ...data }, update: data, include: INCLUDE }));
}

export async function loadHealthProfile(db: Db, patientId: string) {
  const p = await db.patientHealthProfile.findUnique({ where: { patientId }, include: INCLUDE });
  return p ? healthView(p) : null;
}

function healthView(p: Prisma.PatientHealthProfileGetPayload<{ include: typeof INCLUDE }>) {
  const { patientId: _p, updatedById: _u, createdAt: _c, updatedBy, updatedAt, ...rest } = p;
  return {
    ...rest,
    conditionLabels: p.conditions.map((c) => (HEALTH_CONDITIONS as Record<string, string>)[c] ?? c),
    updatedAt: updatedAt.toISOString(),
    updatedBy: p.answeredVia === 'STAFF' ? (updatedBy?.fullName ?? null) : null,
  };
}

/** Allergies the patient told us about. A doctor may not have confirmed them, but a check must not miss them. */
export async function reportedAllergens(db: Db, patientId: string): Promise<string[]> {
  return (await db.patientHealthProfile.findUnique({ where: { patientId }, select: { allergies: true } }))?.allergies ?? [];
}

/** Recorded allergies first, then reported ones that are not recorded under the same name. */
export function withReported<T extends { allergen: string }>(recorded: T[], reported: string[], make: (allergen: string) => T): T[] {
  const known = new Set(recorded.map((a) => a.allergen.trim().toLowerCase()));
  return [...recorded, ...reported.filter((r) => !known.has(r.trim().toLowerCase())).map(make)];
}

/** Two records of one person: reported allergies and conditions of both are kept, other answers from the surviving record first. */
export async function mergeHealthProfiles(tx: Db, survivorId: string, mergedId: string): Promise<void> {
  const [s, m] = await Promise.all([tx.patientHealthProfile.findUnique({ where: { patientId: survivorId } }), tx.patientHealthProfile.findUnique({ where: { patientId: mergedId } })]);
  if (!m) return;
  if (!s) {
    await tx.patientHealthProfile.update({ where: { patientId: mergedId }, data: { patientId: survivorId } });
    return;
  }
  const allergies = withReported(s.allergies.map((allergen) => ({ allergen })), m.allergies, (allergen) => ({ allergen })).map((a) => a.allergen);
  await tx.patientHealthProfile.update({
    where: { patientId: survivorId },
    data: {
      allergies,
      hasAllergies: allergies.length ? 'YES' : (s.hasAllergies ?? m.hasAllergies),
      conditions: [...new Set([...s.conditions, ...m.conditions])],
      bloodGroup: s.bloodGroup ?? m.bloodGroup,
      otherConditions: s.otherConditions ?? m.otherConditions,
      currentMedicines: s.currentMedicines ?? m.currentMedicines,
      pastSurgeries: s.pastSurgeries ?? m.pastSurgeries,
      familyHistory: s.familyHistory ?? m.familyHistory,
      pregnant: s.pregnant ?? m.pregnant,
      tobacco: s.tobacco ?? m.tobacco,
      alcohol: s.alcohol ?? m.alcohol,
    },
  });
}
