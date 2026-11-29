const { contextBridge, ipcRenderer } = require('electron');

// Narrow, explicit API surface; the renderer never gets raw ipcRenderer.
contextBridge.exposeInMainWorld('huddle', {
    isElectron: true,
    platform: process.platform,
    getConfig: () => ipcRenderer.invoke('config:get'),
    setConfig: patch => ipcRenderer.invoke('config:set', patch),
    // Screen share: list windows/screens, then tell main which one the next getDisplayMedia() should use.
    setHideFromCapture: on => ipcRenderer.invoke('window:set-protection', !!on),
    copyText: text => ipcRenderer.invoke('clipboard:write', String(text)),
    moveWindow: dir => ipcRenderer.invoke('window:move', dir),
    toggleWindowVisibility: () => ipcRenderer.invoke('window:toggle-visibility'),
    setToggleHotkey: combo => ipcRenderer.invoke('window:set-toggle-hotkey', combo),
    toggleFullscreen: () => ipcRenderer.invoke('window:toggle-fullscreen'),
    startTunnel: () => ipcRenderer.invoke('tunnel:start'),
    localServerStatus: () => ipcRenderer.invoke('server:status'),
    startLocalServer: () => ipcRenderer.invoke('server:start-local'),
    getScreenSources: () => ipcRenderer.invoke('screen:sources'),
    chooseScreenSource: id => ipcRenderer.invoke('screen:choose', id),
});
