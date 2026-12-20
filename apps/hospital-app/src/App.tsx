import { useCallback, useEffect, useState } from 'react';
import type { MeResponse } from '@lumio/types';
import { api, auth, offlineQueue, setQueueUser } from './lib/api';
import { SignIn } from './screens/SignIn';
import { MfaSetup } from './screens/MfaSetup';
import { Workspace } from './screens/Workspace';

export function App() {
  const [me, setMe] = useState<MeResponse | null>(null);
  const [ended, setEnded] = useState(false);

  const loadMe = useCallback(async () => setMe(await api<MeResponse>('/auth/me')), []);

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

  if (!me) return <SignIn sessionEnded={ended} onSignedIn={async () => { setEnded(false); await loadMe(); }} />;
  if (me.mfaEnrollmentRequired) return <MfaSetup me={me} onDone={loadMe} onCancel={signOut} required />;
  return <Workspace me={me} onSignOut={signOut} onReload={loadMe} />;
}
