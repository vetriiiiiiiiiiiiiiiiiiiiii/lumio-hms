import { app, BrowserWindow, Menu, net, protocol, session, shell } from 'electron';
import { join, normalize, sep } from 'node:path';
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

  const devUrl = process.env.LUMIO_DEV_URL; // e.g. http://localhost:5173 during development
  void win.loadURL(devUrl && !app.isPackaged ? devUrl : `${SCHEME}://${HOST}/index.html`);

  // Only our own origin may be displayed; everything else goes to the system browser.
  const isOwn = (u: string) => u.startsWith(`${SCHEME}://${HOST}/`) || (!!devUrl && !app.isPackaged && u.startsWith(devUrl));
  win.webContents.on('will-navigate', (e, url) => {
    if (!isOwn(url)) {
      e.preventDefault();
      if (/^https:\/\//.test(url)) void shell.openExternal(url);
    }
  });
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https:\/\//.test(url)) void shell.openExternal(url);
    return { action: 'deny' };
  });
}

app.whenReady().then(() => {
  // Deny all device permissions (camera, mic, geolocation, notifications…) for now.
  session.defaultSession.setPermissionRequestHandler((_wc, _permission, callback) => callback(false));
  serveRenderer();
  if (app.isPackaged) Menu.setApplicationMenu(Menu.buildFromTemplate(menuTemplate()));
  createWindow();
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
