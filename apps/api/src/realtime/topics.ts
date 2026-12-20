import type { PermissionCode } from '@lumio/permissions';
import type { liveTopics } from '@lumio/validation';

export type LiveTopic = (typeof liveTopics)[number];

/** Who may follow which stream of hospital events. Any one permission is enough. */
export const TOPIC_PERMISSIONS: Record<LiveTopic, PermissionCode[]> = {
  appointments: ['appointment.read', 'queue.read'],
  clinical: ['consultation.read', 'patient.clinical.read'],
  lab: ['lab.order.read'],
  radiology: ['radiology.order.read'],
  pharmacy: ['pharmacy.prescription.read', 'pharmacy.dispense'],
  inventory: ['inventory.read'],
  billing: ['billing.invoice.read'],
  ipd: ['admission.read', 'nursing.observation.write'],
  voice: ['voice_agent.calls.read'],
};

const PREFIXES: Array<[string, LiveTopic]> = [
  ['appointment.', 'appointments'],
  ['patient.checked_in', 'appointments'],
  ['visit.', 'appointments'],
  ['doctor.schedule_changed', 'appointments'],
  ['consultation.', 'clinical'],
  ['prescription.', 'clinical'],
  ['referral.', 'clinical'],
  ['lab.', 'lab'],
  ['radiology.', 'radiology'],
  ['pharmacy.', 'pharmacy'],
  ['inventory.', 'inventory'],
  ['billing.', 'billing'],
  ['admission.', 'ipd'],
  ['bed.', 'ipd'],
  ['patient.discharged', 'ipd'],
  ['discharge_summary.', 'ipd'],
  ['voice.', 'voice'],
];

export function topicFor(eventType: string): LiveTopic | null {
  for (const [p, t] of PREFIXES) if (eventType === p || eventType.startsWith(p)) return t;
  return null;
}

export function allowedTopics(permissions: ReadonlySet<string>): LiveTopic[] {
  return (Object.keys(TOPIC_PERMISSIONS) as LiveTopic[]).filter((t) => TOPIC_PERMISSIONS[t].some((p) => permissions.has(p)));
}

/** What a live message carries: ids only. Screens re-read through the API, which checks access again. */
export interface LiveEvent {
  id: string;
  type: string;
  topic: LiveTopic;
  entity: string;
  entityId: string;
  at: string;
}
