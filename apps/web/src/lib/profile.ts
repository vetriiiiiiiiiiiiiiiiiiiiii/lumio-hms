'use client';

import type { FamilyRelationship, PortalProfile } from '@lumio/types';

/**
 * The family profile this browser tab is looking at (one account manages up to 3 people). Kept per
 * tab, sent to the API as X-Lumio-Profile, and checked there against the signed-in account.
 */
const KEY = 'lumio.profile';

export function activeProfileId(): string | null {
  if (typeof window === 'undefined') return null;
  return window.sessionStorage.getItem(KEY);
}

export function setActiveProfile(id: string | null) {
  if (id) window.sessionStorage.setItem(KEY, id);
  else window.sessionStorage.removeItem(KEY);
}

/** The selected profile, or the account holder's own when nothing (or something stale) is selected. */
export function currentProfile(profiles: PortalProfile[] | undefined): PortalProfile | undefined {
  if (!profiles?.length) return undefined;
  const id = activeProfileId();
  return profiles.find((p) => p.id === id) ?? profiles.find((p) => p.relationship === 'SELF') ?? profiles[0];
}

export const RELATIONSHIP_LABEL: Record<FamilyRelationship, string> = {
  SELF: 'You', SPOUSE: 'Spouse', FATHER: 'Father', MOTHER: 'Mother', SON: 'Son', DAUGHTER: 'Daughter',
  BROTHER: 'Brother', SISTER: 'Sister', GRANDPARENT: 'Grandparent', GRANDCHILD: 'Grandchild', OTHER: 'Family member',
};

export const profileLabel = (p: PortalProfile) => (p.relationship === 'SELF' ? `${p.fullName} (you)` : `${p.fullName} (${RELATIONSHIP_LABEL[p.relationship].toLowerCase()})`);
