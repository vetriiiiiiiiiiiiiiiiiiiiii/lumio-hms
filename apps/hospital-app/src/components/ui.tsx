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
  return error instanceof ApiError && error.details ? Object.fromEntries(error.details.map((d) => [d.path, d.message])) : {};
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

export function Modal({ title, onClose, children }: { title: string; onClose: () => void; children: React.ReactNode }) {
  return (
    <div className="fixed inset-0 z-50 flex items-start justify-center overflow-y-auto bg-navy/40 p-4 pt-[10vh]" role="dialog" aria-modal="true" aria-label={title}
      onKeyDown={(e) => e.key === 'Escape' && onClose()}>
      <div className="card w-full max-w-lg shadow-lg">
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
      <svg width="26" height="26" viewBox="0 0 28 28" aria-hidden="true">
        <rect width="28" height="28" rx="6" fill="#087F68" />
        <path d="M14 7v14M7 14h14" stroke="#fff" strokeWidth="3.2" strokeLinecap="round" />
      </svg>
      <span className="text-[15px] font-semibold tracking-tight text-navy">Lumio <span className="font-normal text-muted">HMS</span></span>
    </div>
  );
}

export const fmtDateTime = (iso: string | null | undefined, tz = 'Asia/Kolkata') =>
  iso ? new Intl.DateTimeFormat('en-IN', { dateStyle: 'medium', timeStyle: 'short', timeZone: tz }).format(new Date(iso)) : '—';
