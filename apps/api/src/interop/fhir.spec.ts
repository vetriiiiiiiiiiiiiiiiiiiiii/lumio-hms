import { buildFhirBundle, type FhirInput } from './fhir';
import { parseStudies } from './dicomweb';

const base: FhirInput = {
  patient: { id: '00000000-0000-4000-8000-000000000001', globalPatientId: 'LUM-P-000001', fullName: 'Anitha Selvaraj', dateOfBirth: new Date('1988-03-14T00:00:00Z'), gender: 'FEMALE', contacts: [{ type: 'PHONE', value: '+91 98400 77001', isPrimary: true }, { type: 'ADDRESS', value: 'x', isPrimary: false }] },
  visits: [], vitals: [], diagnoses: [], allergies: [], prescriptions: [], labReports: [], radiologyReports: [],
};
type E = { fullUrl: string; resource: Record<string, unknown> & { resourceType: string } };
const entries = (b: Record<string, unknown>) => b.entry as E[];

describe('FHIR bundle', () => {
  it('maps the patient with official identifier, birth date and phone only', () => {
    const [p] = entries(buildFhirBundle(base));
    expect(p!.resource).toMatchObject({ resourceType: 'Patient', gender: 'female', birthDate: '1988-03-14', identifier: [{ value: 'LUM-P-000001' }], telecom: [{ system: 'phone', value: '+91 98400 77001', rank: 1 }] });
  });

  it('maps released lab results with numbers, text, flags and amendments', () => {
    const b = buildFhirBundle({
      ...base,
      labReports: [{
        orderId: 'o1', reportNumber: 'LUM-LR-000001', orderedAt: '2026-12-20T05:00:00.000Z', doctor: 'Dr Meena',
        tests: [
          { name: 'Complete blood count', version: 2, releasedAt: '2026-12-20T08:00:00.000Z', verifiedBy: 'Dr Lab', results: [
            { name: 'Haemoglobin', value: '10.2', unit: 'g/dL', referenceText: '12-15', flag: 'LOW' },
            { name: 'Smear', value: 'Microcytic', unit: null, referenceText: null, flag: null },
          ] },
          { name: 'Not ready yet', version: null, releasedAt: null, verifiedBy: null, results: [] },
        ],
      }],
    });
    const e = entries(b);
    const report = e.find((x) => x.resource.resourceType === 'DiagnosticReport')!.resource;
    expect(report).toMatchObject({ status: 'amended', code: { text: 'Complete blood count' }, resultsInterpreter: [{ display: 'Dr Lab' }] });
    expect((report.result as unknown[]).length).toBe(2);
    const obs = e.filter((x) => x.resource.resourceType === 'Observation').map((x) => x.resource);
    expect(obs[0]).toMatchObject({ valueQuantity: { value: 10.2, unit: 'g/dL' }, interpretation: [{ coding: [{ code: 'L' }] }], referenceRange: [{ text: '12-15' }] });
    expect(obs[1]).toMatchObject({ valueString: 'Microcytic' });
    expect(e.filter((x) => x.resource.resourceType === 'DiagnosticReport')).toHaveLength(1);
  });

  it('maps a verified scan report with its impression and findings', () => {
    const b = buildFhirBundle({ ...base, radiologyReports: [{ orderId: 'r1', reportNumber: 'LUM-RR-000001', serviceName: 'X-ray chest PA', modality: 'XRAY', performedAt: '2026-12-20T06:00:00.000Z', doctor: 'Dr Meena', report: { version: 1, findings: 'Lungs clear.', impression: 'Normal chest radiograph.', verifiedBy: 'Dr Rad', verifiedAt: '2026-12-20T07:00:00.000Z' } }] });
    const r = entries(b).find((x) => x.resource.resourceType === 'DiagnosticReport')!.resource;
    expect(r).toMatchObject({ status: 'final', conclusion: 'Normal chest radiograph.', category: [{ coding: [{ code: 'RAD' }] }] });
    expect(Buffer.from((r.presentedForm as Array<{ data: string }>)[0]!.data, 'base64').toString()).toBe('Lungs clear.');
  });

  it('skips empty vitals and links every reference inside the bundle', () => {
    const b = buildFhirBundle({ ...base, visits: [{ id: 'v1', visitNumber: 'LUM-V-1', type: 'OPD', status: 'COMPLETED', checkedInAt: new Date(), completedAt: new Date(), hospitalName: 'H', departmentName: 'D', doctorName: 'Dr' }], vitals: [{ id: 'x', visitId: 'v1', recordedAt: new Date(), temperatureC: null, pulseBpm: 80, respiratoryRate: null, systolicMmHg: 120, diastolicMmHg: null, spo2Percent: null, weightKg: null, heightCm: null, bloodGlucoseMgDl: null }] });
    const obs = entries(b).filter((x) => x.resource.resourceType === 'Observation');
    expect(obs).toHaveLength(1); // pulse only: a blood pressure needs both numbers
    const urls = new Set(entries(b).map((x) => x.fullUrl));
    expect(urls.has((obs[0]!.resource.encounter as { reference: string }).reference)).toBe(true);
  });
});

describe('DICOMweb study parsing', () => {
  it('keeps valid studies and drops malformed ones', () => {
    expect(parseStudies([{ '0020000D': { vr: 'UI', Value: ['1.2.3'] }, '00080020': { vr: 'DA', Value: ['2026'] } }, {}], 'https://v/{studyUid}')).toEqual([
      { studyInstanceUid: '1.2.3', studyDate: null, description: null, modalities: [], instances: null, viewerUrl: 'https://v/1.2.3' },
    ]);
    expect(() => parseStudies({ not: 'an array' })).toThrow();
  });
});
