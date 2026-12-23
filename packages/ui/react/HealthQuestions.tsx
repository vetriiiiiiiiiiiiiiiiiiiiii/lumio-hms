import { useId } from 'react';
import type { HealthCondition } from '@lumio/validation';

/**
 * The new-patient health questions, asked the same way at reception, by the doctor and on the
 * patient website. Every question can be skipped. The server checks the answers (healthAnswersSchema).
 */
const CONDITIONS: Record<HealthCondition, string> = {
  DIABETES: 'Diabetes (sugar)',
  HYPERTENSION: 'High blood pressure',
  HEART_DISEASE: 'Heart disease',
  ASTHMA: 'Asthma or breathing problems',
  THYROID: 'Thyroid problem',
  KIDNEY_DISEASE: 'Kidney disease',
  LIVER_DISEASE: 'Liver disease',
  EPILEPSY: 'Epilepsy (fits)',
  STROKE: 'Stroke',
  CANCER: 'Cancer',
  TUBERCULOSIS: 'Tuberculosis (TB)',
  BLEEDING_DISORDER: 'Bleeding problem',
};
const ALLERGIES = ['Penicillin', 'Sulfa', 'Aspirin', 'Ibuprofen', 'Paracetamol', 'Dust', 'Peanuts', 'Eggs', 'Milk', 'Seafood', 'Latex'];
const BLOOD_GROUPS = ['A+', 'A-', 'B+', 'B-', 'AB+', 'AB-', 'O+', 'O-'];
const YES_NO = [['YES', 'Yes'], ['NO', 'No'], ['UNKNOWN', 'Not sure']] as const;

export interface HealthForm {
  hasAllergies: string;
  allergies: string[];
  otherAllergies: string;
  conditions: string[];
  otherConditions: string;
  currentMedicines: string;
  pastSurgeries: string;
  familyHistory: string;
  bloodGroup: string;
  pregnant: string;
  tobacco: string;
  alcohol: string;
}
export const EMPTY_HEALTH: HealthForm = { hasAllergies: '', allergies: [], otherAllergies: '', conditions: [], otherConditions: '', currentMedicines: '', pastSurgeries: '', familyHistory: '', bloodGroup: '', pregnant: '', tobacco: '', alcohol: '' };

/** The answers as the server returns them. */
export interface HealthProfile {
  hasAllergies: string | null;
  allergies: string[];
  conditions: string[];
  conditionLabels: string[];
  otherConditions: string | null;
  currentMedicines: string | null;
  pastSurgeries: string | null;
  familyHistory: string | null;
  bloodGroup: string | null;
  pregnant: string | null;
  tobacco: string | null;
  alcohol: string | null;
  answeredVia: string;
  updatedAt: string;
  updatedBy: string | null;
}

export function healthForm(p: HealthProfile | null | undefined): HealthForm {
  if (!p) return EMPTY_HEALTH;
  return {
    hasAllergies: p.hasAllergies ?? '',
    allergies: p.allergies.filter((a) => ALLERGIES.includes(a)),
    otherAllergies: p.allergies.filter((a) => !ALLERGIES.includes(a)).join(', '),
    conditions: p.conditions,
    otherConditions: p.otherConditions ?? '',
    currentMedicines: p.currentMedicines ?? '',
    pastSurgeries: p.pastSurgeries ?? '',
    familyHistory: p.familyHistory ?? '',
    bloodGroup: p.bloodGroup ?? '',
    pregnant: p.pregnant ?? '',
    tobacco: p.tobacco ?? '',
    alcohol: p.alcohol ?? '',
  };
}

/** The request body, or undefined when no question was answered. */
export function healthBody(f: HealthForm): Record<string, unknown> | undefined {
  const { otherAllergies, allergies, conditions, ...text } = f;
  const listed = f.hasAllergies === 'YES' ? [...allergies, ...otherAllergies.split(/[,\n]/).map((x) => x.trim()).filter(Boolean)] : [];
  const answered = Object.fromEntries(Object.entries(text).filter(([, v]) => v.trim() !== ''));
  if (!Object.keys(answered).length && !conditions.length) return undefined;
  return { ...answered, allergies: listed, conditions };
}

/** What is wrong with the answers, in words for the person filling them in. */
export function healthProblem(f: HealthForm): string | null {
  return f.hasAllergies === 'YES' && !f.allergies.length && !f.otherAllergies.trim() ? 'Choose or type the allergy, or answer “Not sure”.' : null;
}

/** Asked only when it can matter. */
export function askPregnancy(gender: string | null | undefined, dateOfBirth: string | null | undefined): boolean {
  if (gender !== 'FEMALE' || !dateOfBirth) return false;
  const years = (Date.now() - new Date(dateOfBirth).getTime()) / 31_557_600_000;
  return years >= 12 && years < 56;
}

const chip = (on: boolean) => `min-h-10 rounded-full border px-4 py-1.5 text-sm font-medium transition-colors ${on ? 'border-primary bg-primary text-white' : 'border-line bg-surface text-ink hover:border-primary'}`;

function Choice({ label, hint, options, value, onChange }: { label: string; hint?: string; options: ReadonlyArray<readonly [string, string]>; value: string; onChange: (v: string) => void }) {
  const id = useId();
  return (
    <div role="group" aria-labelledby={id}>
      <p id={id} className="field-label">{label}</p>
      {hint ? <p className="-mt-0.5 mb-1.5 text-xs text-muted">{hint}</p> : null}
      <div className="flex flex-wrap gap-2">
        {options.map(([v, text]) => <button key={v} type="button" aria-pressed={value === v} className={chip(value === v)} onClick={() => onChange(value === v ? '' : v)}>{text}</button>)}
      </div>
    </div>
  );
}

function Many({ label, options, value, onChange }: { label: string; options: ReadonlyArray<readonly [string, string]>; value: string[]; onChange: (v: string[]) => void }) {
  const id = useId();
  return (
    <div role="group" aria-labelledby={id}>
      <p id={id} className="field-label">{label}</p>
      <div className="flex flex-wrap gap-2">
        {options.map(([v, text]) => <button key={v} type="button" aria-pressed={value.includes(v)} className={chip(value.includes(v))} onClick={() => onChange(value.includes(v) ? value.filter((x) => x !== v) : [...value, v])}>{text}</button>)}
      </div>
    </div>
  );
}

function Text({ label, placeholder, value, onChange, long, max }: { label: string; placeholder?: string; value: string; onChange: (v: string) => void; long?: boolean; max: number }) {
  const id = useId();
  const common = { id, value, placeholder, maxLength: max, onChange: (e: { target: { value: string } }) => onChange(e.target.value) };
  return (
    <div>
      <label htmlFor={id} className="field-label">{label}</label>
      {long ? <textarea rows={2} className="field-input h-auto py-2" {...common} /> : <input className="field-input" {...common} />}
    </div>
  );
}

export function HealthQuestions({ value: f, onChange, pregnancy }: { value: HealthForm; onChange: (f: HealthForm) => void; pregnancy: boolean }) {
  const set = <K extends keyof HealthForm>(k: K) => (v: HealthForm[K]) => onChange({ ...f, [k]: v });
  return (
    <div className="space-y-5">
      <div className="space-y-3">
        <Choice label="Any allergy to a medicine, food or anything else?" options={YES_NO} value={f.hasAllergies} onChange={set('hasAllergies')} />
        {f.hasAllergies === 'YES' ? (
          <div className="space-y-3 rounded-md border border-line bg-canvas p-3">
            <Many label="Allergic to what? Choose all that apply" options={ALLERGIES.map((a) => [a, a] as const)} value={f.allergies} onChange={set('allergies')} />
            <Text label="Anything else" placeholder="Separate with commas" value={f.otherAllergies} onChange={set('otherAllergies')} max={300} />
          </div>
        ) : null}
      </div>
      <Many label="Any of these health problems?" options={Object.entries(CONDITIONS)} value={f.conditions} onChange={set('conditions')} />
      <Text label="Any other health problem" value={f.otherConditions} onChange={set('otherConditions')} max={500} />
      <Text label="Medicines taken now" placeholder="For example: Metformin 500 mg, twice a day" value={f.currentMedicines} onChange={set('currentMedicines')} long max={1000} />
      <Text label="Past operations or hospital stays" placeholder="For example: Appendix removed, 2015" value={f.pastSurgeries} onChange={set('pastSurgeries')} long max={1000} />
      {pregnancy ? <Choice label="Pregnant now?" options={YES_NO} value={f.pregnant} onChange={set('pregnant')} /> : null}
      <Choice label="Blood group" hint="Leave empty if you do not know it." options={BLOOD_GROUPS.map((b) => [b, b.replace('-', '−')] as const)} value={f.bloodGroup} onChange={set('bloodGroup')} />
      <Text label="Illnesses that run in the family" placeholder="For example: Father has diabetes" value={f.familyHistory} onChange={set('familyHistory')} max={500} />
      <Choice label="Tobacco (smoking or chewing)" options={[['NEVER', 'Never'], ['FORMER', 'Stopped'], ['CURRENT', 'Yes']]} value={f.tobacco} onChange={set('tobacco')} />
      <Choice label="Alcohol" options={[['NEVER', 'Never'], ['OCCASIONAL', 'Sometimes'], ['REGULAR', 'Regularly']]} value={f.alcohol} onChange={set('alcohol')} />
    </div>
  );
}

const WORD: Record<string, string> = { YES: 'Yes', NO: 'No', UNKNOWN: 'Not sure', NEVER: 'Never', FORMER: 'Stopped', CURRENT: 'Yes', OCCASIONAL: 'Sometimes', REGULAR: 'Regularly' };

/** The answers as short label/value lines; unanswered questions are left out. */
export function healthLines(p: HealthProfile): Array<[string, string]> {
  const lines: Array<[string, string | null]> = [
    ['Allergies', p.allergies.length ? p.allergies.join(', ') : p.hasAllergies === 'NO' ? 'None' : p.hasAllergies === 'UNKNOWN' ? 'Not sure' : null],
    ['Health problems', [...p.conditionLabels, ...(p.otherConditions ? [p.otherConditions] : [])].join(', ') || null],
    ['Medicines taken now', p.currentMedicines],
    ['Operations, hospital stays', p.pastSurgeries],
    ['Pregnant', p.pregnant && WORD[p.pregnant]!],
    ['Blood group', p.bloodGroup],
    ['Family illnesses', p.familyHistory],
    ['Tobacco', p.tobacco && WORD[p.tobacco]!],
    ['Alcohol', p.alcohol && WORD[p.alcohol]!],
  ];
  return lines.filter((l): l is [string, string] => Boolean(l[1]));
}

/** Steps at the top of a multi-step form. */
export function Steps({ labels, current }: { labels: string[]; current: number }) {
  return (
    <ol className="mb-5 flex gap-2" aria-label={`Step ${current + 1} of ${labels.length}: ${labels[current]}`}>
      {labels.map((l, i) => (
        <li key={l} className="min-w-0 flex-1" aria-current={i === current ? 'step' : undefined}>
          <span className={`block h-1.5 rounded-full ${i <= current ? 'bg-primary' : 'bg-line'}`} />
          <span className={`mt-1 block truncate text-xs ${i === current ? 'font-semibold text-navy' : 'text-muted'}`}>{l}</span>
        </li>
      ))}
    </ol>
  );
}
