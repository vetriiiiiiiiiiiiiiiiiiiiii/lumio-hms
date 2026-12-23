import mark from '../assets/lumio-mark.png';
import { useCallback, useState } from 'react';
import { ApiError } from '../lib/api';

export function Field(props: React.InputHTMLAttributes<HTMLInputElement> & { label: string; error?: string; hint?: string }) {
  const { label, error, hint, id, ...rest } = props;
  const fieldId = id ?? rest.name;
  return (
    <div>
      <label htmlFor={fieldId} className="field-label">{label}</label>
      <input id={fieldId} className={`field-input ${error ? 'border-critical' : ''}`} aria-invalid={Boolean(error)} {...rest} />
      {error ? <p className="mt-1 text-xs text-critical">{error}</p> : hint ? <p className="mt-1 text-xs text-muted">{hint}</p> : null}
    </div>
  );
}

export function Select(props: React.SelectHTMLAttributes<HTMLSelectElement> & { label: string }) {
  const { label, id, children, ...rest } = props;
  return (
    <div>
      <label htmlFor={id ?? rest.name} className="field-label">{label}</label>
      <select id={id ?? rest.name} className="field-input" {...rest}>{children}</select>
    </div>
  );
}

export function ErrorBox({ error }: { error: unknown }) {
  if (!error) return null;
  const msg = error instanceof ApiError ? error.message : error instanceof Error ? error.message : 'Something went wrong.';
  return <div role="alert" className="rounded-md border border-critical/30 bg-critical/5 px-3 py-2 text-sm text-critical">{msg}</div>;
}

export function fieldErrors(error: unknown): Record<string, string> {
  return error instanceof ApiError && Array.isArray(error.details) ? Object.fromEntries(error.details.map((d) => [d.path, d.message])) : {};
}

export function PageHeader({ title, subtitle, actions }: { title: string; subtitle?: string; actions?: React.ReactNode }) {
  return (
    <div className="mb-5 flex flex-wrap items-end justify-between gap-3">
      <div>
        <h1 className="text-xl font-semibold tracking-tight text-navy">{title}</h1>
        {subtitle ? <p className="mt-0.5 text-sm text-muted">{subtitle}</p> : null}
      </div>
      {actions ? <div className="flex gap-2">{actions}</div> : null}
    </div>
  );
}

export function Empty({ title, body }: { title: string; body?: string }) {
  return (
    <div className="px-6 py-10 text-center">
      <p className="font-medium text-navy">{title}</p>
      {body ? <p className="mt-1 text-sm text-muted">{body}</p> : null}
    </div>
  );
}

export function Modal({ title, onClose, children, wide }: { title: string; onClose: () => void; children: React.ReactNode; wide?: boolean }) {
  return (
    <div className="fixed inset-0 z-50 flex items-start justify-center overflow-y-auto bg-navy/40 p-4 pt-[10vh]" role="dialog" aria-modal="true" aria-label={title}
      onKeyDown={(e) => e.key === 'Escape' && onClose()}>
      <div className={`card w-full shadow-lg ${wide ? 'max-w-4xl' : 'max-w-lg'}`}>
        <div className="flex items-center justify-between border-b border-line px-5 py-3">
          <h2 className="font-semibold text-navy">{title}</h2>
          <button className="btn-ghost h-8 px-2" onClick={onClose} aria-label="Close">✕</button>
        </div>
        <div className="p-5">{children}</div>
      </div>
    </div>
  );
}

export function Logo() {
  return (
    <div className="flex items-center gap-2.5">
      <img src={mark} width={32} height={32} alt="" />
      <span className="text-[15px] font-semibold tracking-tight text-navy">Lumio <span className="font-normal text-muted">HMS</span></span>
    </div>
  );
}

export const fmtDateTime = (iso: string | null | undefined, tz = 'Asia/Kolkata') =>
  iso ? new Intl.DateTimeFormat('en-IN', { dateStyle: 'medium', timeStyle: 'short', timeZone: tz }).format(new Date(iso)) : '—';

export const fmtTime = (iso: string, tz = 'Asia/Kolkata') => new Intl.DateTimeFormat('en-IN', { hour: 'numeric', minute: '2-digit', timeZone: tz }).format(new Date(iso));
export const fmtDate = (iso: string, tz = 'Asia/Kolkata') => new Intl.DateTimeFormat('en-IN', { weekday: 'short', day: 'numeric', month: 'short', timeZone: tz }).format(new Date(iso));
/** "YYYY-MM-DD" in the hospital timezone. */
export const localDay = (d = new Date(), tz = 'Asia/Kolkata') => new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit' }).format(d);
export const addDay = (date: string, n: number) => {
  const [y, m, d] = date.split('-').map(Number) as [number, number, number];
  return new Date(Date.UTC(y, m - 1, d + n)).toISOString().slice(0, 10);
};
export const age = (dob: string) => {
  const b = new Date(`${dob}T00:00:00Z`);
  const now = new Date();
  let a = now.getUTCFullYear() - b.getUTCFullYear();
  if (now.getUTCMonth() < b.getUTCMonth() || (now.getUTCMonth() === b.getUTCMonth() && now.getUTCDate() < b.getUTCDate())) a -= 1;
  return a;
};
export const titleCase = (s: string) => s.toLowerCase().replace(/_/g, ' ').replace(/^\w/, (c) => c.toUpperCase());

const STATUS_STYLE: Record<string, string> = {
  CONFIRMED: 'bg-primary-subtle text-primary',
  PENDING: 'bg-warning/10 text-warning',
  CHECKED_IN: 'bg-warning/10 text-warning',
  IN_CONSULTATION: 'bg-navy/10 text-navy',
  COMPLETED: 'bg-success/10 text-success',
  CANCELLED: 'bg-canvas text-muted',
  NO_SHOW: 'bg-critical/10 text-critical',
  RESCHEDULED: 'bg-canvas text-muted',
};
export function StatusBadge({ status }: { status: string }) {
  return <span className={`badge ${STATUS_STYLE[status] ?? 'bg-canvas text-muted'}`}>{status === 'CHECKED_IN' ? 'Waiting' : titleCase(status)}</span>;
}

export interface Journey { stage: 'WAITING' | 'WITH_DOCTOR' | 'AT_TESTS' | 'RESULTS_READY' | 'AT_PHARMACY' | 'MEDICINES_READY' | 'DONE' | 'CANCELLED'; testsOrdered: number; testsDone: number }
const STAGE: Record<Journey['stage'], [string, string]> = {
  WAITING: ['Waiting for doctor', 'bg-warning/10 text-warning'],
  WITH_DOCTOR: ['With doctor', 'bg-navy/10 text-navy'],
  AT_TESTS: ['At lab / scan', 'bg-warning/10 text-warning'],
  RESULTS_READY: ['Results ready: see doctor', 'bg-success/10 text-success'],
  AT_PHARMACY: ['At pharmacy', 'bg-primary-subtle text-primary'],
  MEDICINES_READY: ['Medicines ready', 'bg-success/10 text-success'],
  DONE: ['Done', 'bg-canvas text-muted'],
  CANCELLED: ['Cancelled', 'bg-canvas text-muted'],
};
/** Where the patient is now: doctor, lab/scan, back to the doctor, pharmacy. */
export function StageBadge({ journey }: { journey: Journey }) {
  const [label, style] = STAGE[journey.stage];
  return <><span className={`badge ${style}`}>{label}</span>{journey.stage === 'AT_TESTS' ? <span className="mt-0.5 block text-xs text-muted">{journey.testsDone} of {journey.testsOrdered} ready</span> : null}</>;
}

/** Where to send the patient next, in the words staff would use. */
export function nextStop(j: Journey, vitalsRecorded: boolean): string {
  switch (j.stage) {
    case 'WAITING': return vitalsRecorded ? 'Wait for the doctor' : 'Nurse: vitals';
    case 'WITH_DOCTOR': return 'With the doctor';
    case 'AT_TESTS': return `Lab / scan (${j.testsDone} of ${j.testsOrdered} ready)`;
    case 'RESULTS_READY': return 'Back to the doctor';
    case 'AT_PHARMACY': return 'Pharmacy';
    case 'MEDICINES_READY': return 'Collect medicines';
    case 'DONE': return 'Finished';
    case 'CANCELLED': return 'Cancelled';
  }
}

export function Tabs<T extends string>({ value, onChange, tabs }: { value: T; onChange: (v: T) => void; tabs: Array<{ id: T; label: string; count?: number }> }) {
  return (
    <div className="mb-4 flex flex-wrap gap-1 border-b border-line" role="tablist">
      {tabs.map((t) => (
        <button key={t.id} role="tab" aria-selected={value === t.id} onClick={() => onChange(t.id)}
          className={`-mb-px border-b-2 px-3 py-2 text-sm ${value === t.id ? 'border-primary font-medium text-primary' : 'border-transparent text-muted hover:text-ink'}`}>
          {t.label}{t.count !== undefined ? <span className="ml-1.5 text-xs text-muted">{t.count}</span> : null}
        </button>
      ))}
    </div>
  );
}

/** Runs an async action with busy + error state. */
export function useAction() {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const run = useCallback(async <T,>(fn: () => Promise<T>): Promise<T | undefined> => {
    setBusy(true);
    setError(null);
    try {
      return await fn();
    } catch (e) {
      setError(e);
      return undefined;
    } finally {
      setBusy(false);
    }
  }, []);
  return { busy, error, setError, run };
}
