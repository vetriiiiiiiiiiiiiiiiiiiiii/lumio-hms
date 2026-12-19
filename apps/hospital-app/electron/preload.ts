import { contextBridge } from 'electron';

/** The only things the renderer learns about the host. No Node APIs, no IPC channels. */
contextBridge.exposeInMainWorld('lumioHost', {
  kind: 'desktop',
  platform: process.platform,
});
