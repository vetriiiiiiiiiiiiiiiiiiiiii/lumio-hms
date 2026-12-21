import { useCallback, useEffect, useState } from 'react';
import type { MeResponse } from '@lumio/types';
import { api, auth, isWebApp, offlineQueue, restoreSession, setQueueUser } from './lib/api';
import { SignIn } from './screens/SignIn';
import { MfaSetup } from './screens/MfaSetup';
import { Workspace } from './screens/Workspace';

export function App() {
  const [me, setMe] = useState<MeResponse | null>(null);
  const [ended, setEnded] = useState(false);
  // The browser app first tries to continue the session kept in its cookie (page reloads, new tabs).
  const [restoring, setRestoring] = useState(isWebApp);

  const loadMe = useCallback(async () => setMe(await api<MeResponse>('/auth/me')), []);

  useEffect(() => {
    if (!isWebApp) return;
    void (async () => {
      try {
        if (await restoreSession()) {
          const m = await api<MeResponse>('/auth/me');
          if (m.userType !== 'PATIENT') setMe(m);
          else auth.set(null);
        }
      } catch {
        auth.set(null);
      } finally {
        setRestoring(false);
      }
    })();
  }, []);

  useEffect(() => {
    auth.onEnded(() => {
      setMe(null);
      setEnded(true);
    });
  }, []);

  const signOut = useCallback(async () => {
    await api('/auth/logout', { method: 'POST' }).catch(() => undefined);
    offlineQueue.clear();
    setQueueUser(null);
    auth.set(null);
    setMe(null);
  }, []);

  if (restoring) return <div className="flex min-h-screen items-center justify-center text-sm text-muted">Loading…</div>;
  if (!me) return <SignIn sessionEnded={ended} onSignedIn={async () => { setEnded(false); await loadMe(); }} />;
  if (me.mfaEnrollmentRequired) return <MfaSetup me={me} onDone={loadMe} onCancel={signOut} required />;
  return <Workspace me={me} onSignOut={signOut} onReload={loadMe} />;
}
