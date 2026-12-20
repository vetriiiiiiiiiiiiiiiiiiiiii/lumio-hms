import { contextBridge, ipcRenderer } from 'electron';

export interface UpdateInfo {
  version: string;
  releaseUrl: string;
}

/**
 * Everything the renderer can ask of the desktop host. No Node APIs; a few fixed IPC calls, each
 * validated in the main process (sender origin, argument shape).
 */
contextBridge.exposeInMainWorld('lumioHost', {
  kind: 'desktop',
  platform: process.platform,
  /** Opens the system print dialog for the current page. */
  print: (): Promise<boolean> => ipcRenderer.invoke('lumio:print'),
  /** Saves the current page as a PDF where the user chooses. Resolves to false if cancelled. */
  savePdf: (suggestedName: string): Promise<boolean> => ipcRenderer.invoke('lumio:save-pdf', String(suggestedName).slice(0, 120)),
  /** Asks the host whether a newer release exists. */
  checkForUpdate: (): Promise<UpdateInfo | null> => ipcRenderer.invoke('lumio:check-update'),
  /** Opens the release page of a newer version in the system browser. */
  openRelease: (): Promise<void> => ipcRenderer.invoke('lumio:open-release'),
  /** Signed builds: calls back once a newer version has downloaded (also if it already has). */
  onUpdateReady: (cb: (version: string) => void): void => {
    void ipcRenderer.invoke('lumio:update-ready').then((v: unknown) => typeof v === 'string' && cb(v));
    ipcRenderer.on('lumio:update-ready', (_e, v: unknown) => typeof v === 'string' && cb(v));
  },
  /** Restarts into the downloaded version. */
  installUpdate: (): Promise<boolean> => ipcRenderer.invoke('lumio:install-update'),
});
