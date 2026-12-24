// The page's way to desk.mjs: these calls and no others.
const { contextBridge, ipcRenderer } = require('electron')

const call = name => (...args) => ipcRenderer.invoke('murcott-window:' + name, ...args)
contextBridge.exposeInMainWorld('murcottWindow', {
  openExternal: call('openExternal'),
  inFront: call('inFront'),
  notify: call('notify'),
  dismiss: call('dismiss'),
  support: call('support'),
  openNotificationSettings: call('openNotificationSettings'),
  setBadge: call('setBadge'),
  keepAwake: call('keepAwake'),
  onNotificationClick(listener) {
    const heard = (_event, target) => listener(target)
    ipcRenderer.on('murcott-window:notification-click', heard)
    return () => ipcRenderer.off('murcott-window:notification-click', heard)
  }
})
