import { readFileSync } from 'node:fs';
import { join } from 'node:path';

/**
 * Silent updates need a code-signed build: macOS refuses to install unsigned updates, and on
 * Windows the updater checks the new installer is signed by the same publisher. Unsigned builds
 * keep the notify-and-download flow instead.
 */
export function autoUpdateEnabled(o: { isPackaged: boolean; signed: boolean; platform: string; disabledByEnv?: boolean }): boolean {
  return o.isPackaged && o.signed && !o.disabledByEnv && (o.platform === 'win32' || o.platform === 'darwin');
}

/** The release workflow sets "lumioSigned": true in the packaged package.json when it signed the build. */
export function readSignedFlag(appPath: string): boolean {
  try {
    return (JSON.parse(readFileSync(join(appPath, 'package.json'), 'utf8')) as { lumioSigned?: unknown }).lumioSigned === true;
  } catch {
    return false;
  }
}

export interface Updater {
  autoDownload: boolean;
  autoInstallOnAppQuit: boolean;
  on(event: 'update-downloaded', cb: (info: { version: string }) => void): unknown;
  on(event: 'error', cb: (e: Error) => void): unknown;
  checkForUpdates(): Promise<unknown>;
  quitAndInstall(): void;
}

/** Downloads updates in the background and reports when one is ready to install on restart. */
export function startAutoUpdate(updater: Updater, onReady: (version: string) => void, everyMs = 6 * 60 * 60_000): () => void {
  updater.autoDownload = true;
  updater.autoInstallOnAppQuit = true;
  updater.on('update-downloaded', (info) => onReady(info.version));
  updater.on('error', () => undefined); // offline or GitHub unavailable: try again later
  const check = () => void updater.checkForUpdates().catch(() => undefined);
  check();
  const t = setInterval(check, everyMs);
  return () => clearInterval(t);
}
