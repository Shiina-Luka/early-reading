import { contextBridge, ipcRenderer } from 'electron';

contextBridge.exposeInMainWorld(
  'earlyReading',
  Object.freeze({
    getBootstrap: () => ipcRenderer.invoke('early-reading:get-bootstrap'),
    supportsFullscreen: true,
    toggleFullscreen: () => ipcRenderer.invoke('early-reading:toggle-fullscreen'),
    openRepo: () => ipcRenderer.invoke('early-reading:open-repo'),

  }),
);
