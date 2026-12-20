import { app, BrowserWindow, dialog, ipcMain, Menu, net, protocol, session, shell, type IpcMainInvokeEvent } from 'electron';
import { writeFile } from 'node:fs/promises';
import { join, normalize, sep } from 'node:path';
import { isNewer, safePdfName } from './update';
import { autoUpdateEnabled, readSignedFlag, startAutoUpdate, type Updater } from './auto-update';
import { pathToFileURL } from 'node:url';

/**
 * Lumio HMS desktop shell.
 * Security: renderer is sandboxed, context-isolated, no Node integration; content is served from a
 * private app:// origin (never file://); navigation and new windows are locked down; external
 * links open in the system browser; no secrets or database access live in this app.
 */
const SCHEME = 'app';
const HOST = 'lumio-hms';
const RENDERER_DIR = join(__dirname, '../dist');

protocol.registerSchemesAsPrivileged([
  { scheme: SCHEME, privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true } },
]);

if (!app.requestSingleInstanceLock()) app.quit();

function serveRenderer() {
  protocol.handle(SCHEME, (request) => {
    const url = new URL(request.url);
    if (url.host !== HOST) return new Response('Not found', { status: 404 });
    const rel = decodeURIComponent(url.pathname === '/' ? '/index.html' : url.pathname);
    const target = normalize(join(RENDERER_DIR, rel));
    if (!target.startsWith(RENDERER_DIR + sep)) return new Response('Forbidden', { status: 403 });
    return net.fetch(pathToFileURL(target).toString());
  });
}

function createWindow() {
  const win = new BrowserWindow({
    width: 1360,
    height: 860,
    minWidth: 1024,
    minHeight: 680,
    title: 'Lumio HMS',
    backgroundColor: '#F5F7F8',
    show: false,
    webPreferences: {
      preload: join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webSecurity: true,
      spellcheck: true,
    },
  });
  win.once('ready-to-show', () => win.show());
  // The page blocks closing while nursing entries saved offline have not been sent yet.
  win.webContents.on('will-prevent-unload', (e) => {
    const choice = dialog.showMessageBoxSync(win, {
      type: 'warning',
      buttons: ['Keep the app open', 'Close and lose them'],
      defaultId: 0,
      cancelId: 0,
      title: 'Entries not yet synced',
      message: 'Some vitals, notes or doses were saved while offline and have not reached the server yet.',
      detail: 'They are kept only in this window. If you close it now, they are lost and must be entered again.',
    });
    if (choice === 1) e.preventDefault();
  });

  const devUrl = process.env.LUMIO_DEV_URL; // e.g. http://localhost:5173 during development
  void win.loadURL(devUrl && !app.isPackaged ? devUrl : `${SCHEME}://${HOST}/index.html`);

  // Only our own origin may be displayed; everything else goes to the system browser.
  const isOwn = (u: string) => u.startsWith(`${SCHEME}://${HOST}/`) || (!!devUrl && !app.isPackaged && u.startsWith(devUrl));
  win.webContents.on('will-navigate', (e, url) => {
    if (!isOwn(url)) {
      e.preventDefault();
      if (/^https:\/\//.test(url) || /^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?\//.test(url)) void shell.openExternal(url);
    }
  });
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https:\/\//.test(url)) void shell.openExternal(url);
    return { action: 'deny' };
  });
}

// ───────── Restricted IPC: printing, PDF and update checks ─────────

const RELEASES_REPO = 'vetriiiiiiiiiiiiiiiiiiiiii/lumio-hms';
let latest: { version: string; releaseUrl: string } | null = null;
/** Set when silent updates run (signed builds); then the manual check stays quiet. */
let updater: Updater | null = null;
let readyVersion: string | null = null;

/** Only our own page may call the host. */
function fromOwnPage(e: IpcMainInvokeEvent) {
  const url = e.senderFrame?.url ?? '';
  const devUrl = process.env.LUMIO_DEV_URL;
  return url.startsWith(`${SCHEME}://${HOST}/`) || (!!devUrl && !app.isPackaged && url.startsWith(devUrl));
}

function registerIpc() {
  ipcMain.handle('lumio:print', async (e) => {
    if (!fromOwnPage(e)) return false;
    return new Promise<boolean>((resolve) => e.sender.print({ silent: false, printBackground: true }, (ok) => resolve(ok)));
  });

  ipcMain.handle('lumio:save-pdf', async (e, name: unknown) => {
    if (!fromOwnPage(e)) return false;
    const win = BrowserWindow.fromWebContents(e.sender);
    const { canceled, filePath } = await dialog.showSaveDialog(win!, {
      title: 'Save as PDF',
      defaultPath: join(app.getPath('documents'), safePdfName(typeof name === 'string' ? name : 'document')),
      filters: [{ name: 'PDF', extensions: ['pdf'] }],
    });
    if (canceled || !filePath) return false;
    const pdf = await e.sender.printToPDF({ printBackground: true, pageSize: 'A4' });
    await writeFile(filePath, pdf);
    return true;
  });

  ipcMain.handle('lumio:install-update', (e) => {
    if (!fromOwnPage(e) || !updater || !readyVersion) return false;
    updater.quitAndInstall();
    return true;
  });

  ipcMain.handle('lumio:update-ready', (e) => (fromOwnPage(e) ? readyVersion : null));

  ipcMain.handle('lumio:check-update', async (e) => {
    if (!fromOwnPage(e) || updater) return null;
    try {
      const res = await net.fetch(`https://api.github.com/repos/${RELEASES_REPO}/releases/latest`, { headers: { Accept: 'application/vnd.github+json', 'User-Agent': 'LumioHMS-Desktop' } });
      if (!res.ok) return null;
      const body = (await res.json()) as { tag_name?: string; html_url?: string };
      const version = (body.tag_name ?? '').replace(/^v/, '');
      if (!version || !isNewer(version, app.getVersion())) return null;
      const releaseUrl = typeof body.html_url === 'string' && body.html_url.startsWith(`https://github.com/${RELEASES_REPO}/releases/`) ? body.html_url : `https://github.com/${RELEASES_REPO}/releases/latest`;
      latest = { version, releaseUrl };
      return latest;
    } catch {
      return null; // Offline or rate-limited: no update offered, nothing else changes.
    }
  });

  ipcMain.handle('lumio:open-release', async (e) => {
    if (!fromOwnPage(e) || !latest) return;
    await shell.openExternal(latest.releaseUrl);
  });
}

app.whenReady().then(() => {
  registerIpc();
  // Deny all device permissions (camera, mic, geolocation, notifications…) for now.
  session.defaultSession.setPermissionRequestHandler((_wc, _permission, callback) => callback(false));
  serveRenderer();
  if (app.isPackaged) Menu.setApplicationMenu(Menu.buildFromTemplate(menuTemplate()));
  createWindow();
  void setUpSilentUpdates();
  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

app.on('second-instance', () => {
  const [win] = BrowserWindow.getAllWindows();
  if (win) {
    if (win.isMinimized()) win.restore();
    win.focus();
  }
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});

function menuTemplate(): Electron.MenuItemConstructorOptions[] {
  return [
    ...(process.platform === 'darwin' ? [{ role: 'appMenu' as const }] : []),
    { role: 'editMenu' },
    { label: 'View', submenu: [{ role: 'reload' }, { type: 'separator' }, { role: 'resetZoom' }, { role: 'zoomIn' }, { role: 'zoomOut' }, { type: 'separator' }, { role: 'togglefullscreen' }] },
    { role: 'windowMenu' },
    { role: 'help', submenu: [{ label: 'Lumio HMS website', click: () => void shell.openExternal('https://hms.lumiodigital.store') }] },
  ];
}

async function setUpSilentUpdates() {
  if (!autoUpdateEnabled({ isPackaged: app.isPackaged, signed: readSignedFlag(app.getAppPath()), platform: process.platform, disabledByEnv: process.env.LUMIO_DISABLE_AUTO_UPDATE === '1' })) return;
  const { autoUpdater } = await import('electron-updater');
  updater = autoUpdater as unknown as Updater;
  startAutoUpdate(updater, (version) => {
    readyVersion = version;
    for (const w of BrowserWindow.getAllWindows()) w.webContents.send('lumio:update-ready', version);
  });
}
