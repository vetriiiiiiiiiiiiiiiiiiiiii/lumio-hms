import type { PrismaService } from '../common/prisma/prisma.service';
import type { Tx } from './context';

/**
 * Where an OPD patient is now: doctor → lab/scan → back to the doctor → pharmacy. Always worked out
 * from the orders, prescriptions and dispensations themselves, so it cannot drift from them.
 */
export type JourneyStage = 'WAITING' | 'WITH_DOCTOR' | 'AT_TESTS' | 'RESULTS_READY' | 'AT_PHARMACY' | 'MEDICINES_READY' | 'DONE' | 'CANCELLED';

export interface JourneyFacts {
  visitStatus: string;
  appointmentStatus: string | null;
  hasConsultation: boolean;
  lab: Array<{ reviewedAt: Date | null; items: Array<{ status: string; verifiedAt: Date | null }> }>;
  radiology: Array<{ status: string; verifiedAt: Date | null; reviewedAt: Date | null }>;
  /** Current finalized prescriptions; dispensation is null until the pharmacy gives a token. */
  prescriptions: Array<{ dispensation: { status: string } | null }>;
}

export interface Journey {
  stage: JourneyStage;
  testsOrdered: number;
  testsDone: number;
}

const LAB_DONE = ['VERIFIED', 'RELEASED'];

export function journeyOf(f: JourneyFacts): Journey {
  const items = f.lab.flatMap((o) => o.items).filter((i) => i.status !== 'CANCELLED');
  const scans = f.radiology.filter((o) => o.status !== 'CANCELLED');
  const testsOrdered = items.length + scans.length;
  const testsDone = items.filter((i) => LAB_DONE.includes(i.status)).length + scans.filter((o) => o.status === 'VERIFIED').length;
  const out = (stage: JourneyStage): Journey => ({ stage, testsOrdered, testsDone });
  if (f.visitStatus === 'CANCELLED') return out('CANCELLED');
  if (f.visitStatus === 'OPEN') {
    if (testsDone < testsOrdered) return out('AT_TESTS');
    const unread = (reviewed: Date | null, at: Date | null) => at !== null && (reviewed === null || reviewed < at);
    const unreviewed =
      f.lab.some((o) => o.items.some((i) => LAB_DONE.includes(i.status) && unread(o.reviewedAt, i.verifiedAt))) ||
      scans.some((o) => unread(o.reviewedAt, o.verifiedAt));
    if (unreviewed) return out('RESULTS_READY');
    return out(f.hasConsultation || f.appointmentStatus === 'IN_CONSULTATION' ? 'WITH_DOCTOR' : 'WAITING');
  }
  if (f.prescriptions.some((p) => !p.dispensation || p.dispensation.status === 'QUEUED')) return out('AT_PHARMACY');
  if (f.prescriptions.some((p) => p.dispensation?.status === 'READY')) return out('MEDICINES_READY');
  return out('DONE');
}

/** Add to a visit query, then pass the row to journeyFromVisit. */
export const JOURNEY_INCLUDE = {
  appointment: { select: { status: true } },
  consultation: { select: { id: true } },
  labOrders: { select: { reviewedAt: true, items: { select: { status: true, verifiedAt: true } } } },
  radiologyOrders: { select: { status: true, verifiedAt: true, reviewedAt: true } },
  prescriptions: { where: { status: 'FINALIZED' as const }, select: { dispensation: { select: { status: true } } } },
};

export async function journeysFor(db: Tx | PrismaService, visitIds: string[]): Promise<Map<string, Journey>> {
  if (visitIds.length === 0) return new Map();
  const rows = await db.visit.findMany({ where: { id: { in: visitIds } }, select: { id: true, status: true, ...JOURNEY_INCLUDE } });
  return new Map(
    rows.map((v) => [
      v.id,
      journeyOf({ visitStatus: v.status, appointmentStatus: v.appointment?.status ?? null, hasConsultation: Boolean(v.consultation), lab: v.labOrders, radiology: v.radiologyOrders, prescriptions: v.prescriptions }),
    ]),
  );
}

/** Visits that already have a set of vitals (entries marked as errors do not count). */
export async function visitsWithVitals(db: Tx | PrismaService, visitIds: string[]): Promise<Set<string>> {
  if (visitIds.length === 0) return new Set();
  const rows = await db.vital.findMany({ where: { visitId: { in: visitIds }, enteredInError: false }, select: { visitId: true }, distinct: ['visitId'] });
  return new Set(rows.map((r) => r.visitId!));
}

/** Tests and scans ordered in the visit whose results are not verified yet. */
export async function pendingTests(db: Tx | PrismaService, visitId: string): Promise<number> {
  const j = (await journeysFor(db, [visitId])).get(visitId);
  return j ? j.testsOrdered - j.testsDone : 0;
}
