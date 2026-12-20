/**
 * FHIR R4 export of a patient's record, as a `collection` Bundle.
 *
 * Plain FHIR R4 core resources only. It does not claim any national profile (ABDM / NDHM): those
 * need the ABDM specifications, sandbox access and certification. Codes use LOINC for vital signs
 * and ICD-10 when a diagnosis has one; everything else is carried as text.
 */
import { randomUUID } from 'node:crypto';

export const ID_SYSTEM = {
  patient: 'https://hms.lumiodigital.store/fhir/sid/patient-id',
  visit: 'https://hms.lumiodigital.store/fhir/sid/visit-id',
  prescription: 'https://hms.lumiodigital.store/fhir/sid/prescription-id',
  report: 'https://hms.lumiodigital.store/fhir/sid/report-id',
} as const;

export type FhirResource = { resourceType: string; id: string } & Record<string, unknown>;

export interface PatientIn {
  id: string;
  globalPatientId: string;
  fullName: string;
  dateOfBirth: Date;
  gender: string | null;
  contacts: Array<{ type: string; value: string; isPrimary: boolean }>;
}
export interface VisitIn { id: string; visitNumber: string; type: string; status: string; checkedInAt: Date; completedAt: Date | null; hospitalName: string; departmentName: string; doctorName: string }
export interface VitalIn { id: string; visitId: string | null; recordedAt: Date; temperatureC: number | null; pulseBpm: number | null; respiratoryRate: number | null; systolicMmHg: number | null; diastolicMmHg: number | null; spo2Percent: number | null; weightKg: number | null; heightCm: number | null; bloodGlucoseMgDl: number | null }
export interface DiagnosisIn { id: string; visitId: string; icdCode: string | null; description: string; type: string; status: string; createdAt: Date }
export interface AllergyIn { id: string; allergen: string; category: string; reaction: string | null; severity: string; status: string; createdAt: Date }
export interface PrescriptionIn { id: string; prescriptionNumber: string; visitId: string; status: string; version: number; finalizedAt: Date | null; prescriberName: string; items: Array<{ medicineName: string; strength: string | null; form: string | null; dose: string; route: string; frequency: string; durationDays: number | null; quantity: number | null; instructions: string | null }> }
export interface LabReportIn { orderId: string; reportNumber: string; orderedAt: string; doctor: string; tests: Array<{ name: string; version: number | null; releasedAt: string | null; verifiedBy: string | null; results: Array<{ name: string; value: string; unit: string | null; referenceText: string | null; flag: string | null }> }> }
export interface RadiologyReportIn { orderId: string; reportNumber: string | null; serviceName: string; modality: string; performedAt: string | null; doctor: string; report: { version: number; findings: string | null; impression: string | null; verifiedBy: string | null; verifiedAt: string | null } }

export interface FhirInput {
  patient: PatientIn;
  visits: VisitIn[];
  vitals: VitalIn[];
  diagnoses: DiagnosisIn[];
  allergies: AllergyIn[];
  prescriptions: PrescriptionIn[];
  labReports: LabReportIn[];
  radiologyReports: RadiologyReportIn[];
}

const iso = (d: Date) => d.toISOString();
const LOINC = 'http://loinc.org';
const UCUM = 'http://unitsofmeasure.org';
const VITAL_CATEGORY = [{ coding: [{ system: 'http://terminology.hl7.org/CodeSystem/observation-category', code: 'vital-signs', display: 'Vital Signs' }] }];
const LAB_CATEGORY = [{ coding: [{ system: 'http://terminology.hl7.org/CodeSystem/observation-category', code: 'laboratory', display: 'Laboratory' }] }];

const VITALS: Array<{ key: keyof VitalIn; code: string; display: string; unit: string; ucum: string }> = [
  { key: 'temperatureC', code: '8310-5', display: 'Body temperature', unit: '°C', ucum: 'Cel' },
  { key: 'pulseBpm', code: '8867-4', display: 'Heart rate', unit: 'beats/min', ucum: '/min' },
  { key: 'respiratoryRate', code: '9279-1', display: 'Respiratory rate', unit: 'breaths/min', ucum: '/min' },
  { key: 'spo2Percent', code: '59408-5', display: 'Oxygen saturation by pulse oximetry', unit: '%', ucum: '%' },
  { key: 'weightKg', code: '29463-7', display: 'Body weight', unit: 'kg', ucum: 'kg' },
  { key: 'heightCm', code: '8302-2', display: 'Body height', unit: 'cm', ucum: 'cm' },
  { key: 'bloodGlucoseMgDl', code: '2339-0', display: 'Glucose [Mass/volume] in Blood', unit: 'mg/dL', ucum: 'mg/dL' },
];

const GENDER: Record<string, string> = { FEMALE: 'female', MALE: 'male', OTHER: 'other', UNDISCLOSED: 'unknown' };
const FLAG: Record<string, string> = { LOW: 'L', HIGH: 'H', CRITICAL_LOW: 'LL', CRITICAL_HIGH: 'HH', ABNORMAL: 'A', NORMAL: 'N' };

/** Builds the Bundle. Every reference points inside the Bundle (urn:uuid full URLs). */
export function buildFhirBundle(input: FhirInput, now = new Date()): Record<string, unknown> {
  const entries: FhirResource[] = [];
  const url = (r: FhirResource) => `urn:uuid:${r.id}`;
  const add = (r: FhirResource) => {
    entries.push(r);
    return { reference: url(r) };
  };
  const p = input.patient;
  const patientRef = add({
    resourceType: 'Patient',
    id: p.id,
    identifier: [{ use: 'official', system: ID_SYSTEM.patient, value: p.globalPatientId }],
    name: [{ text: p.fullName }],
    birthDate: iso(p.dateOfBirth).slice(0, 10),
    ...(p.gender ? { gender: GENDER[p.gender] ?? 'unknown' } : {}),
    telecom: p.contacts
      .filter((c) => c.type === 'PHONE' || c.type === 'EMAIL')
      .map((c) => ({ system: c.type === 'PHONE' ? 'phone' : 'email', value: c.value, ...(c.isPrimary ? { rank: 1 } : {}) })),
  });

  const encounters = new Map<string, { reference: string }>();
  for (const v of input.visits) {
    encounters.set(
      v.id,
      add({
        resourceType: 'Encounter',
        id: v.id,
        identifier: [{ system: ID_SYSTEM.visit, value: v.visitNumber }],
        status: v.status === 'COMPLETED' ? 'finished' : v.status === 'CANCELLED' ? 'cancelled' : 'in-progress',
        class: v.type === 'IPD'
          ? { system: 'http://terminology.hl7.org/CodeSystem/v3-ActCode', code: 'IMP', display: 'inpatient encounter' }
          : { system: 'http://terminology.hl7.org/CodeSystem/v3-ActCode', code: 'AMB', display: 'ambulatory' },
        subject: patientRef,
        period: { start: iso(v.checkedInAt), ...(v.completedAt ? { end: iso(v.completedAt) } : {}) },
        serviceProvider: { display: v.hospitalName },
        serviceType: { text: v.departmentName },
        participant: [{ individual: { display: v.doctorName } }],
      }),
    );
  }
  const encounterOf = (visitId: string | null) => (visitId && encounters.get(visitId)) || undefined;

  for (const v of input.vitals) {
    const base = { resourceType: 'Observation', status: 'final', category: VITAL_CATEGORY, subject: patientRef, effectiveDateTime: iso(v.recordedAt), ...(encounterOf(v.visitId) ? { encounter: encounterOf(v.visitId) } : {}) };
    for (const d of VITALS) {
      const value = v[d.key];
      if (value === null || value === undefined) continue;
      add({ ...base, id: randomUUID(), code: { coding: [{ system: LOINC, code: d.code, display: d.display }], text: d.display }, valueQuantity: { value: Number(value), unit: d.unit, system: UCUM, code: d.ucum } });
    }
    if (v.systolicMmHg !== null && v.diastolicMmHg !== null) {
      add({
        ...base,
        id: randomUUID(),
        code: { coding: [{ system: LOINC, code: '85354-9', display: 'Blood pressure panel' }], text: 'Blood pressure' },
        component: [
          { code: { coding: [{ system: LOINC, code: '8480-6', display: 'Systolic blood pressure' }] }, valueQuantity: { value: v.systolicMmHg, unit: 'mmHg', system: UCUM, code: 'mm[Hg]' } },
          { code: { coding: [{ system: LOINC, code: '8462-4', display: 'Diastolic blood pressure' }] }, valueQuantity: { value: v.diastolicMmHg, unit: 'mmHg', system: UCUM, code: 'mm[Hg]' } },
        ],
      });
    }
  }

  for (const d of input.diagnoses) {
    add({
      resourceType: 'Condition',
      id: d.id,
      clinicalStatus: { coding: [{ system: 'http://terminology.hl7.org/CodeSystem/condition-clinical', code: d.status === 'RESOLVED' ? 'resolved' : d.status === 'INACTIVE' ? 'inactive' : 'active' }] },
      verificationStatus: { coding: [{ system: 'http://terminology.hl7.org/CodeSystem/condition-ver-status', code: d.type === 'FINAL' ? 'confirmed' : d.type === 'DIFFERENTIAL' ? 'differential' : 'provisional' }] },
      category: [{ coding: [{ system: 'http://terminology.hl7.org/CodeSystem/condition-category', code: 'encounter-diagnosis' }] }],
      code: { ...(d.icdCode ? { coding: [{ system: 'http://hl7.org/fhir/sid/icd-10', code: d.icdCode }] } : {}), text: d.description },
      subject: patientRef,
      ...(encounterOf(d.visitId) ? { encounter: encounterOf(d.visitId) } : {}),
      recordedDate: iso(d.createdAt),
    });
  }

  for (const a of input.allergies) {
    add({
      resourceType: 'AllergyIntolerance',
      id: a.id,
      clinicalStatus: { coding: [{ system: 'http://terminology.hl7.org/CodeSystem/allergyintolerance-clinical', code: a.status === 'RESOLVED' ? 'resolved' : a.status === 'INACTIVE' ? 'inactive' : 'active' }] },
      category: [a.category === 'DRUG' ? 'medication' : a.category === 'FOOD' ? 'food' : 'environment'],
      ...(a.severity !== 'UNKNOWN' ? { criticality: a.severity === 'SEVERE' ? 'high' : 'low' } : {}),
      code: { text: a.allergen },
      patient: patientRef,
      recordedDate: iso(a.createdAt),
      ...(a.reaction ? { reaction: [{ manifestation: [{ text: a.reaction }], ...(a.severity !== 'UNKNOWN' ? { severity: a.severity.toLowerCase() } : {}) }] } : {}),
    });
  }

  for (const rx of input.prescriptions) {
    rx.items.forEach((it, i) => {
      add({
        resourceType: 'MedicationRequest',
        id: randomUUID(),
        identifier: [{ system: ID_SYSTEM.prescription, value: `${rx.prescriptionNumber}/v${rx.version}/${i + 1}` }],
        status: rx.status === 'CANCELLED' ? 'cancelled' : 'active',
        intent: 'order',
        medicationCodeableConcept: { text: [it.medicineName, it.strength, it.form].filter(Boolean).join(' ') },
        subject: patientRef,
        ...(encounterOf(rx.visitId) ? { encounter: encounterOf(rx.visitId) } : {}),
        ...(rx.finalizedAt ? { authoredOn: iso(rx.finalizedAt) } : {}),
        requester: { display: rx.prescriberName },
        dosageInstruction: [{ text: [it.dose, it.route, it.frequency, it.durationDays ? `for ${it.durationDays} days` : null, it.instructions].filter(Boolean).join(', ') }],
        ...(it.quantity !== null ? { dispenseRequest: { quantity: { value: it.quantity } } } : {}),
      });
    });
  }

  for (const lab of input.labReports) {
    for (const t of lab.tests) {
      if (t.version === null) continue;
      const results = t.results.map((r) => {
        const n = Number(r.value);
        return add({
          resourceType: 'Observation',
          id: randomUUID(),
          status: t.version! > 1 ? 'amended' : 'final',
          category: LAB_CATEGORY,
          code: { text: r.name },
          subject: patientRef,
          ...(t.releasedAt ? { issued: t.releasedAt } : {}),
          ...(r.value.trim() !== '' && Number.isFinite(n) ? { valueQuantity: { value: n, ...(r.unit ? { unit: r.unit } : {}) } } : { valueString: r.value }),
          ...(r.flag && FLAG[r.flag] ? { interpretation: [{ coding: [{ system: 'http://terminology.hl7.org/CodeSystem/v3-ObservationInterpretation', code: FLAG[r.flag] }] }] } : {}),
          ...(r.referenceText ? { referenceRange: [{ text: r.referenceText }] } : {}),
        });
      });
      add({
        resourceType: 'DiagnosticReport',
        id: randomUUID(),
        identifier: [{ system: ID_SYSTEM.report, value: `${lab.reportNumber}/${t.name}/v${t.version}` }],
        status: t.version > 1 ? 'amended' : 'final',
        category: [{ coding: [{ system: 'http://terminology.hl7.org/CodeSystem/v2-0074', code: 'LAB', display: 'Laboratory' }] }],
        code: { text: t.name },
        subject: patientRef,
        ...(t.releasedAt ? { issued: t.releasedAt } : {}),
        ...(t.verifiedBy ? { resultsInterpreter: [{ display: t.verifiedBy }] } : {}),
        result: results,
      });
    }
  }

  for (const r of input.radiologyReports) {
    add({
      resourceType: 'DiagnosticReport',
      id: randomUUID(),
      identifier: [{ system: ID_SYSTEM.report, value: `${r.reportNumber ?? r.orderId}/v${r.report.version}` }],
      status: r.report.version > 1 ? 'amended' : 'final',
      category: [{ coding: [{ system: 'http://terminology.hl7.org/CodeSystem/v2-0074', code: 'RAD', display: 'Radiology' }] }],
      code: { text: `${r.serviceName} (${r.modality})` },
      subject: patientRef,
      ...(r.performedAt ? { effectiveDateTime: r.performedAt } : {}),
      ...(r.report.verifiedAt ? { issued: r.report.verifiedAt } : {}),
      ...(r.report.verifiedBy ? { resultsInterpreter: [{ display: r.report.verifiedBy }] } : {}),
      ...(r.report.impression ? { conclusion: r.report.impression } : {}),
      ...(r.report.findings ? { presentedForm: [{ contentType: 'text/plain', data: Buffer.from(r.report.findings, 'utf8').toString('base64'), title: 'Findings' }] } : {}),
    });
  }

  return {
    resourceType: 'Bundle',
    id: randomUUID(),
    meta: { lastUpdated: iso(now), tag: [{ system: 'https://hms.lumiodigital.store/fhir/tag', code: 'lumio-export', display: 'Exported from Lumio HMS' }] },
    type: 'collection',
    timestamp: iso(now),
    entry: entries.map((r) => ({ fullUrl: url(r), resource: r })),
  };
}
