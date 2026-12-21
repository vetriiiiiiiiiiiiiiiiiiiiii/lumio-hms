import { isNewer } from '../../electron/update';
import { isWebApp } from './api';

const RELEASES = 'vetriiiiiiiiiiiiiiiiiiiiii/lumio-hms';

/** Prints the current screen: the system dialog on desktop, the browser's elsewhere. */
export async function printPage() {
  if (window.lumioHost?.print) await window.lumioHost.print();
  else window.print();
}

/** Desktop only: save the current screen as a PDF file. */
export const canSavePdf = () => Boolean(window.lumioHost?.savePdf);
export async function savePdf(name: string) {
  return window.lumioHost?.savePdf ? window.lumioHost.savePdf(name) : false;
}

export interface Update {
  /** True when the update is downloaded and installs on restart. */
  ready?: boolean;
  version: string;
  open: () => void;
}

/** Looks for a newer published release. Returns null when up to date, offline or not checkable. */
export async function checkForUpdate(): Promise<Update | null> {
  // The browser version is served by the website, so it is always the current release.
  if (isWebApp) return null;
  try {
    if (window.lumioHost?.checkForUpdate) {
      const u = await window.lumioHost.checkForUpdate();
      return u ? { version: u.version, open: () => void window.lumioHost?.openRelease?.() } : null;
    }
    // Android app (Capacitor) or browser preview: ask GitHub directly.
    const res = await fetch(`https://api.github.com/repos/${RELEASES}/releases/latest`, { headers: { Accept: 'application/vnd.github+json' } });
    if (!res.ok) return null;
    const body = (await res.json()) as { tag_name?: string };
    const version = (body.tag_name ?? '').replace(/^v/, '');
    if (!version || !isNewer(version, __APP_VERSION__)) return null;
    const url = `https://github.com/${RELEASES}/releases/latest/download/Lumio-HMS.apk`;
    return { version, open: () => window.open(url, '_blank', 'noopener') };
  } catch {
    return null;
  }
}

/** Opens a page in the system browser (desktop: through the window-open handler; Android: the system browser). */
export function openInBrowser(url: string) {
  window.open(url, '_blank', 'noopener');
}

/** Signed desktop builds update silently; this tells the UI when a restart will install one. */
export function onUpdateReady(cb: (u: Update) => void): void {
  window.lumioHost?.onUpdateReady?.((version) => cb({ version, ready: true, open: () => void window.lumioHost?.installUpdate?.() }));
}
