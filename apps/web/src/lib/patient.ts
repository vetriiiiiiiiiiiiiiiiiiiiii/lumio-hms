'use client';

import { useCallback, useEffect, useState } from 'react';
import type { MeResponse } from '@lumio/types';
import { api, ApiError, ensureSession, setAccessToken } from './api';
import { activeProfileId, setActiveProfile } from './profile';

export interface PatientProfile {
  id: string;
  globalPatientId: string;
  fullName: string;
  dateOfBirth: string;
  gender: string | null;
  status: string;
  addressLine1: string | null;
  city: string | null;
  state: string | null;
  postalCode: string | null;
  createdAt: string;
  contacts: Array<{ id: string; type: 'PHONE' | 'EMAIL' | 'EMERGENCY_CONTACT'; value: string; isPrimary: boolean; verifiedAt: string | null; name: string | null; relationship: string | null }>;
  consents: Array<{ id: string; type: string; status: string; version: string; grantedAt: string }>;
}

export interface DirectoryHospital {
  id: string;
  code: string;
  name: string;
  city: string | null;
  state: string | null;
  phone: string | null;
  email: string | null;
  addressLine1: string | null;
  departments: Array<{ id: string; code: string; name: string; type: string }>;
}

/** Loads the signed-in patient; redirects to sign-in when there is no valid session. */
export function usePatient() {
  const [me, setMe] = useState<MeResponse | null>(null);
  const [profile, setProfile] = useState<PatientProfile | null>(null);
  const [error, setError] = useState<unknown>(null);

  const load = useCallback(async () => {
    if (!(await ensureSession())) {
      window.location.replace('/patient/login');
      return;
    }
    try {
      const m = await api<MeResponse>('/auth/me');
      if (!m.patient) {
        window.location.replace('/patient/add-profile');
        return;
      }
      // A selection from another account (or a removed profile) falls back to the holder's own.
      const chosen = activeProfileId();
      if (chosen && !m.profiles?.some((p) => p.id === chosen)) setActiveProfile(null);
      const p = await api<PatientProfile>('/patients/me');
      setMe(m);
      setProfile(p);
    } catch (e) {
      if (e instanceof ApiError && (e.status === 401 || e.status === 403)) {
        setAccessToken(null);
        window.location.replace('/patient/login');
        return;
      }
      setError(e);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  return { me, profile, error, reload: load };
}

export async function signOut(everywhere = false) {
  try {
    await api(everywhere ? '/auth/logout-all' : '/auth/logout', { method: 'POST' });
  } finally {
    setAccessToken(null);
    setActiveProfile(null);
    window.location.replace('/patient/login');
  }
}
