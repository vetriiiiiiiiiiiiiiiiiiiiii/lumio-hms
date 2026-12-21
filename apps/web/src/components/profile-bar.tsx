'use client';

import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { useEffect, useState } from 'react';
import type { MeResponse, PortalProfile } from '@lumio/types';
import { api, ensureSession } from '@/lib/api';
import { currentProfile, profileLabel, setActiveProfile } from '@/lib/profile';

/** Pages without a signed-in patient: no bar there. */
const PUBLIC = ['/patient/login', '/patient/register', '/patient/add-profile'];

/**
 * "Viewing records for …": everything on the portal (appointments, records, bills, reports) is for
 * the person chosen here. One account manages up to three people sharing its mobile number.
 */
export function ProfileBar() {
  const path = usePathname();
  const [profiles, setProfiles] = useState<PortalProfile[] | null>(null);

  useEffect(() => {
    if (PUBLIC.includes(path)) return;
    void (async () => {
      if (!(await ensureSession())) return;
      const me = await api<MeResponse>('/auth/me').catch(() => null);
      setProfiles(me?.profiles ?? null);
    })();
  }, [path]);

  if (PUBLIC.includes(path) || !profiles?.length) return null;
  const current = currentProfile(profiles)!;
  const choose = (id: string) => {
    setActiveProfile(profiles.find((p) => p.id === id)?.relationship === 'SELF' ? null : id);
    window.location.reload();
  };

  return (
    <div className="border-b border-line bg-primary/5">
      <div className="mx-auto flex w-full max-w-6xl flex-wrap items-center gap-x-3 gap-y-1 px-5 py-2 text-sm">
        <label htmlFor="profile-switch" className="text-muted">Viewing records for</label>
        {profiles.length > 1 ? (
          <select id="profile-switch" className="field-input w-auto py-1" value={current.id} onChange={(e) => choose(e.target.value)}>
            {profiles.map((p) => <option key={p.id} value={p.id}>{profileLabel(p)}</option>)}
          </select>
        ) : (
          <b className="text-navy">{current.fullName}</b>
        )}
        <span className="text-xs text-muted">{current.globalPatientId}</span>
        <Link href="/patient/family" className="ml-auto text-primary underline-offset-2 hover:underline">Family ({profiles.length} of 3)</Link>
      </div>
    </div>
  );
}
