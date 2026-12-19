import type { Gender, LabValueType, PrismaClient, RadiologyModality } from '@prisma/client';

/**
 * DEMO catalogue. Reference and critical ranges are typical adult values for demonstration only:
 * every hospital's laboratory must review and set its own ranges before clinical use.
 */
interface R { sex?: Gender; low?: number; high?: number; criticalLow?: number; criticalHigh?: number; text?: string }
interface P { code: string; name: string; unit?: string; valueType?: LabValueType; options?: string[]; normalOptions?: string[]; decimals?: number; ranges?: R[] }
interface T { code: string; name: string; category: string; specimenType: string; price: number; turnaroundHours: number; instructions?: string; parameters: P[] }

const PRESENCE = ['Nil', 'Trace', '1+', '2+', '3+', '4+'];

export const DEMO_LAB_TESTS: T[] = [
  {
    code: 'CBC', name: 'Complete blood count', category: 'Haematology', specimenType: 'EDTA blood', price: 350, turnaroundHours: 6,
    parameters: [
      { code: 'HB', name: 'Haemoglobin', unit: 'g/dL', decimals: 1, ranges: [{ sex: 'MALE', low: 13, high: 17, criticalLow: 7, criticalHigh: 20 }, { sex: 'FEMALE', low: 12, high: 15, criticalLow: 7, criticalHigh: 20 }, { low: 12, high: 17, criticalLow: 7, criticalHigh: 20 }] },
      { code: 'WBC', name: 'Total leucocyte count', unit: '×10³/µL', decimals: 1, ranges: [{ low: 4, high: 11, criticalLow: 2, criticalHigh: 30 }] },
      { code: 'PLT', name: 'Platelet count', unit: '×10³/µL', decimals: 0, ranges: [{ low: 150, high: 410, criticalLow: 50, criticalHigh: 1000 }] },
    ],
  },
  {
    code: 'FBS', name: 'Fasting blood sugar', category: 'Biochemistry', specimenType: 'Fluoride plasma', price: 120, turnaroundHours: 4, instructions: 'Fast for 8–10 hours; water is allowed.',
    parameters: [{ code: 'GLU-F', name: 'Glucose (fasting)', unit: 'mg/dL', decimals: 0, ranges: [{ low: 70, high: 99, criticalLow: 50, criticalHigh: 400 }] }],
  },
  {
    code: 'LIPID', name: 'Lipid profile', category: 'Biochemistry', specimenType: 'Serum', price: 600, turnaroundHours: 8, instructions: 'Fast for 10–12 hours.',
    parameters: [
      { code: 'CHOL', name: 'Total cholesterol', unit: 'mg/dL', decimals: 0, ranges: [{ high: 200 }] },
      { code: 'TG', name: 'Triglycerides', unit: 'mg/dL', decimals: 0, ranges: [{ high: 150 }] },
      { code: 'HDL', name: 'HDL cholesterol', unit: 'mg/dL', decimals: 0, ranges: [{ low: 40 }] },
      { code: 'LDL', name: 'LDL cholesterol', unit: 'mg/dL', decimals: 0, ranges: [{ high: 100 }] },
    ],
  },
  {
    code: 'CREAT', name: 'Serum creatinine', category: 'Biochemistry', specimenType: 'Serum', price: 200, turnaroundHours: 6,
    parameters: [{ code: 'CREAT', name: 'Creatinine', unit: 'mg/dL', decimals: 2, ranges: [{ sex: 'MALE', low: 0.7, high: 1.3, criticalHigh: 10 }, { sex: 'FEMALE', low: 0.6, high: 1.1, criticalHigh: 10 }, { low: 0.6, high: 1.3, criticalHigh: 10 }] }],
  },
  {
    code: 'K', name: 'Serum potassium', category: 'Biochemistry', specimenType: 'Serum', price: 180, turnaroundHours: 4,
    parameters: [{ code: 'K', name: 'Potassium', unit: 'mmol/L', decimals: 1, ranges: [{ low: 3.5, high: 5.1, criticalLow: 2.8, criticalHigh: 6.2 }] }],
  },
  {
    code: 'URINE-R', name: 'Urine routine', category: 'Clinical pathology', specimenType: 'Urine', price: 150, turnaroundHours: 4, instructions: 'Early-morning midstream sample in the container provided.',
    parameters: [
      { code: 'COLOUR', name: 'Colour', valueType: 'TEXT' },
      { code: 'PROT', name: 'Protein', valueType: 'OPTION', options: PRESENCE, normalOptions: ['Nil'] },
      { code: 'SUGAR', name: 'Sugar', valueType: 'OPTION', options: PRESENCE, normalOptions: ['Nil'] },
      { code: 'PUS', name: 'Pus cells', unit: '/hpf', decimals: 0, ranges: [{ high: 5 }] },
    ],
  },
];

export const DEMO_LAB_PACKAGES = [{ code: 'BASIC-HC', name: 'Basic health check', price: 1100, tests: ['CBC', 'FBS', 'LIPID', 'CREAT'] }];

export const DEMO_RADIOLOGY: Array<{ code: string; name: string; modality: RadiologyModality; bodyPart: string; price: number; durationMinutes: number; preparationInstructions?: string }> = [
  { code: 'XR-CHEST-PA', name: 'X-ray chest PA view', modality: 'XRAY', bodyPart: 'Chest', price: 400, durationMinutes: 10, preparationInstructions: 'Remove jewellery and metal objects from the chest area.' },
  { code: 'USG-ABD', name: 'Ultrasound whole abdomen', modality: 'ULTRASOUND', bodyPart: 'Abdomen', price: 1200, durationMinutes: 20, preparationInstructions: 'Fast for 6 hours. Drink 4–5 glasses of water an hour before and do not empty your bladder.' },
  { code: 'CT-BRAIN', name: 'CT brain (plain)', modality: 'CT', bodyPart: 'Head', price: 2500, durationMinutes: 15 },
  { code: 'MRI-KNEE', name: 'MRI knee', modality: 'MRI', bodyPart: 'Knee', price: 6000, durationMinutes: 30, preparationInstructions: 'Tell the staff about any implant, pacemaker or metal in the body. Remove all metal objects.' },
];

/** Creates missing catalogue entries; never overwrites what a hospital has edited. */
export async function seedDiagnosticsCatalogue(prisma: PrismaClient, hospitalId: string) {
  for (const t of DEMO_LAB_TESTS) {
    if (await prisma.labTest.findUnique({ where: { hospitalId_code: { hospitalId, code: t.code } } })) continue;
    await prisma.labTest.create({
      data: {
        hospitalId, code: t.code, name: t.name, category: t.category, specimenType: t.specimenType, price: t.price, turnaroundHours: t.turnaroundHours, instructions: t.instructions ?? null,
        parameters: {
          create: t.parameters.map((p, i) => ({
            code: p.code, name: p.name, unit: p.unit ?? null, valueType: p.valueType ?? 'NUMERIC', options: p.options ?? [], normalOptions: p.normalOptions ?? [], decimals: p.decimals ?? 1, sortOrder: i,
            ranges: { create: (p.ranges ?? []).map((r) => ({ sex: r.sex ?? null, low: r.low ?? null, high: r.high ?? null, criticalLow: r.criticalLow ?? null, criticalHigh: r.criticalHigh ?? null, text: r.text ?? null })) },
          })),
        },
      },
    });
  }
  for (const p of DEMO_LAB_PACKAGES) {
    if (await prisma.labPackage.findUnique({ where: { hospitalId_code: { hospitalId, code: p.code } } })) continue;
    const tests = await prisma.labTest.findMany({ where: { hospitalId, code: { in: p.tests } }, select: { id: true } });
    await prisma.labPackage.create({ data: { hospitalId, code: p.code, name: p.name, price: p.price, items: { create: tests.map((t) => ({ testId: t.id })) } } });
  }
  for (const s of DEMO_RADIOLOGY) {
    if (await prisma.radiologyService.findUnique({ where: { hospitalId_code: { hospitalId, code: s.code } } })) continue;
    await prisma.radiologyService.create({ data: { hospitalId, ...s, preparationInstructions: s.preparationInstructions ?? null } });
  }
}
