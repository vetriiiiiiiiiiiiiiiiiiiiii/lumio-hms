'use client';

import { ApiError } from '@/lib/api';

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

export function FormError({ error }: { error: unknown }) {
  if (!error) return null;
  const message = error instanceof ApiError ? error.message : 'Something went wrong. Please try again.';
  return (
    <div role="alert" className="rounded-md border border-critical/30 bg-critical/5 px-3 py-2 text-sm text-critical">
      {message}
    </div>
  );
}

/** Maps API validation details to { field: message }. */
export function fieldErrors(error: unknown): Record<string, string> {
  if (!(error instanceof ApiError) || !Array.isArray(error.details)) return {};
  return Object.fromEntries(error.details.map((d) => [d.path, d.message]));
}
