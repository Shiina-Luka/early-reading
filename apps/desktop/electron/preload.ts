import { contextBridge, ipcRenderer } from 'electron';

contextBridge.exposeInMainWorld(
  'earlyReading',
  Object.freeze({
    getBootstrap: () => ipcRenderer.invoke('early-reading:get-bootstrap'),
    toggleFullscreen: () => ipcRenderer.invoke('early-reading:toggle-fullscreen'),
  }),
);
