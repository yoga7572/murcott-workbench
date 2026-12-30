// The page's way to desk.mjs: these calls and no others.
const { contextBridge, ipcRenderer, webUtils } = require('electron')

// The person's languages as set in macOS. Chromium tells the page only the one it has a file for.
const LANGUAGES = '--murcott-languages='
const languages = process.argv.find(word => word.startsWith(LANGUAGES))?.slice(LANGUAGES.length).split(',').filter(Boolean) ?? []

const call = name => (...args) => ipcRenderer.invoke('murcott-window:' + name, ...args)
contextBridge.exposeInMainWorld('murcottWindow', {
  languages,
  guide: {
    automatic: process.argv.includes('--murcott-guide=true'),
    permissions: call('guidePermissions'),
    openPermission: call('guideOpenPermission'),
    github: call('guideGitHub'),
    pickSound: call('guidePickSound'),
    customSound: call('guideCustomSound'),
    activity: call('guideActivity'),
    onActivity(listener) {
      const heard = (_event, state) => listener(state)
      ipcRenderer.on('murcott-window:activity', heard)
      return () => ipcRenderer.off('murcott-window:activity', heard)
    }
  },
  firstRun: {
    due: process.argv.includes('--murcott-first-run=true'),
    claim: call('firstRunClaim'),
    cardShown: call('firstRunCardShown'),
    stage: call('firstRunStage')
  },
  // Where a file the person dragged in is on this computer; '' for one that is on no disk.
  pathOf: file => webUtils.getPathForFile(file),
  projectPages: call('projectPages'),
  confirmItem: call('confirmItem'),
  board: call('board'),
  onBoardChanged(listener) {
    const heard = () => listener()
    ipcRenderer.on('murcott-window:board-changed', heard)
    return () => ipcRenderer.off('murcott-window:board-changed', heard)
  },
  pickLocalProject: call('pickLocalProject'),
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
