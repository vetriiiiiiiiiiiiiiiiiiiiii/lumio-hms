/**
 * FHIR `document` Bundles for ABDM health-information transfer: one per care context (visit) and hiType,
 * with a Composition first, typed with the SNOMED CT codes ABDM's NRCeS profiles use for each record type.
 *
 * These are FHIR R4 core resources wrapped as documents. They have not been run through the NRCeS
 * validator and do not claim conformance to its profiles; check them in the ABDM sandbox before go-live.
 */
import { randomUUID } from 'node:crypto';
import { buildFhirBundle, type FhirInput, type FhirResource, ID_SYSTEM } from '../interop/fhir';

export const HI_TYPES = ['OPConsultation', 'Prescription', 'DiagnosticReport'] as const;
export type HiType = (typeof HI_TYPES)[number];

const COMPOSITION_TYPE: Record<HiType, { code: string; display: string; title: string }> = {
  OPConsultation: { code: '371530004', display: 'Clinical consultation report', title: 'Consultation report' },
  Prescription: { code: '440545006', display: 'Prescription record', title: 'Prescription' },
  DiagnosticReport: { code: '721981007', display: 'Diagnostic studies report', title: 'Diagnostic report' },
};

/** Which hiTypes one visit's released records hold. */
export function hiTypesOf(input: FhirInput, visitId: string): HiType[] {
  const out: HiType[] = [];
  if (input.diagnoses.some((d) => d.visitId === visitId) || input.vitals.some((v) => v.visitId === visitId)) out.push('OPConsultation');
  if (input.prescriptions.some((p) => p.visitId === visitId && p.status === 'FINALIZED')) out.push('Prescription');
  if (input.labReports.length + input.radiologyReports.length > 0) out.push('DiagnosticReport');
  return out;
}

/** Narrows one visit's records to what a hiType carries. */
function only(input: FhirInput, hiType: HiType): FhirInput {
  const none = { vitals: [], diagnoses: [], allergies: [], prescriptions: [], labReports: [], radiologyReports: [] };
  if (hiType === 'OPConsultation') return { ...input, ...none, vitals: input.vitals, diagnoses: input.diagnoses, allergies: input.allergies };
  if (hiType === 'Prescription') return { ...input, ...none, prescriptions: input.prescriptions.filter((p) => p.status === 'FINALIZED') };
  return { ...input, ...none, labReports: input.labReports, radiologyReports: input.radiologyReports };
}

export function documentFor(input: FhirInput, visitId: string, hiType: HiType, now = new Date()): Record<string, unknown> {
  const visit = input.visits.find((v) => v.id === visitId);
  if (!visit) throw new Error('visit not in input');
  const collection = buildFhirBundle(only({ ...input, visits: [visit] }, hiType), now) as { entry: Array<{ fullUrl: string; resource: FhirResource }> };
  const entries = collection.entry;
  const ref = (t: string) => entries.filter((e) => e.resource.resourceType === t).map((e) => ({ reference: e.fullUrl }));
  const patient = ref('Patient')[0];
  const encounter = ref('Encounter')[0];
  const t = COMPOSITION_TYPE[hiType];
  const sections =
    hiType === 'OPConsultation'
      ? [
          { title: 'Vital signs', entry: ref('Observation') },
          { title: 'Diagnoses', entry: ref('Condition') },
          { title: 'Allergies', entry: ref('AllergyIntolerance') },
        ]
      : hiType === 'Prescription'
        ? [{ title: 'Medications', entry: ref('MedicationRequest') }]
        : [{ title: 'Reports', entry: [...ref('DiagnosticReport'), ...ref('Observation')] }];
  const composition: FhirResource = {
    resourceType: 'Composition',
    id: randomUUID(),
    identifier: { system: ID_SYSTEM.visit, value: `${visit.visitNumber}/${hiType}` },
    status: 'final',
    type: { coding: [{ system: 'http://snomed.info/sct', code: t.code, display: t.display }], text: t.title },
    subject: patient,
    ...(encounter ? { encounter } : {}),
    date: now.toISOString(),
    author: [{ display: visit.doctorName }],
    custodian: { display: visit.hospitalName },
    title: `${t.title}, ${visit.hospitalName}`,
    section: sections.filter((s) => s.entry.length > 0),
  };
  return {
    resourceType: 'Bundle',
    id: randomUUID(),
    meta: { lastUpdated: now.toISOString() },
    identifier: { system: 'urn:ietf:rfc:3986', value: `urn:uuid:${randomUUID()}` },
    type: 'document',
    timestamp: now.toISOString(),
    entry: [{ fullUrl: `urn:uuid:${composition.id}`, resource: composition }, ...entries],
  };
}
