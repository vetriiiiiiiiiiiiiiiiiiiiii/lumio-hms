'use client';

import { Suspense, useEffect, useState } from 'react';
import { useSearchParams } from 'next/navigation';
import { AuthShell } from '@/components/auth-shell';
import { FormError } from '@/components/form';
import { api } from '@/lib/api';

function Verify() {
  const token = useSearchParams().get('token') ?? '';
  const [state, setState] = useState<'working' | 'done' | 'failed'>('working');
  const [error, setError] = useState<unknown>(null);
  useEffect(() => {
    if (!token) return setState('failed');
    api('/auth/verify-email', { body: { token }, auth: false })
      .then(() => setState('done'))
      .catch((e) => {
        setError(e);
        setState('failed');
      });
  }, [token]);
  return (
    <AuthShell title={state === 'done' ? 'Email verified' : state === 'failed' ? 'Could not verify' : 'Verifying…'}>
      {state === 'failed' ? <FormError error={error ?? new Error()} /> : null}
      {state !== 'working' ? <a href="/patient" className="btn-primary mt-4 w-full">Go to patient portal</a> : <p className="text-sm text-muted">One moment.</p>}
    </AuthShell>
  );
}

export default function VerifyEmailPage() {
  return <Suspense><Verify /></Suspense>;
}
