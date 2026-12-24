import { getDefaultSettings } from '../../../../../shared/murcott-profiles/constants'
import { SETTINGS_STORAGE_KEY, UI_STORAGE_KEY } from '../web-storage'

// The page keeps its settings, layout and small notes in the browser's storage, which belongs to one
// port. The local host has the copy that counts: it is put into that storage before the page is drawn,
// and what the page writes there afterwards is sent back.

type Values = Record<string, unknown>
type Change = {
  settings: { set: Values; unset: string[] }
  ui: { set: Values; unset: string[] }
  items: Record<string, string | null>
}
type Kept = { known: boolean; settings: Values; ui: Values; items: Record<string, string> }
type Call = <T>(method: string, params?: unknown, timeoutMs?: number) => Promise<T>

/** What a new CLI starts with. The host checks these, so they are sent on their own (settings.update). */
export const HOST_LAUNCH_SETTING_KEYS = [
  'agentDefaultArgs',
  'agentDefaultEnv',
  'agentLaunchChoices',
  'agentPermissionDefault',
  'agentPermissionOverrides',
  'agentCmdOverrides',
  'disabledTuiAgents',
  'defaultTuiAgent'
] as const

// Settled by the host or about this window only; the page's own document may hold a stale one.
const NOT_FROM_THE_PAGE = new Set<string>([
  ...HOST_LAUNCH_SETTING_KEYS,
  'activeRuntimeEnvironmentId',
  'agentSkillSharingEnabled',
  'artifactSharingEnabled',
  'nativeChatAutoContinueAfterUsageLimit',
  'nestWorkspaces',
  'skillsPageAvailable',
  'workspaceDir',
  'worktreeVisibilityDefaults',
  'zcodePlanSite'
])
// This window's key to the host, caches, half-written messages.
const STAYS_HERE =
  /^murcott\.web\.(runtimeEnvironment|e2ee|githubCache|pendingExplorerRoots)|^murcott\.mermaid\.|^murcott:(nativeChatComposerDraft|desktopStructuredAgentSessionOutbox|structuredAgentLaunch|terminal-startup-timing|render-desync)|^murcott-web-device/
const isItem = (key: string): boolean =>
  key.startsWith('murcott') &&
  key !== SETTINGS_STORAGE_KEY &&
  key !== UI_STORAGE_KEY &&
  !STAYS_HERE.test(key)

const parse = (text: string | null): Values | null => {
  try {
    const value: unknown = JSON.parse(text ?? 'null')
    return value && typeof value === 'object' && !Array.isArray(value) ? (value as Values) : null
  } catch {
    return null
  }
}
const keysOf = (storage: Storage): string[] =>
  Array.from({ length: storage.length }, (_, index) => storage.key(index) ?? '')
const same = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b)
const defaults = (): Values => JSON.parse(JSON.stringify(getDefaultSettings('~'))) as Values

function difference(before: Values, now: Values, skip?: ReadonlySet<string>) {
  const wanted = (key: string): boolean => !skip?.has(key)
  return {
    set: Object.fromEntries(
      Object.entries(now).filter(([key, value]) => wanted(key) && !same(value, before[key]))
    ),
    unset: Object.keys(before).filter((key) => wanted(key) && !(key in now))
  }
}

let undo: (() => void) | null = null
let flush: (() => Promise<void>) | null = null

/** Resolves when everything written so far is with the host; rejects when it could not be kept. */
export const flushHostCopy = (): Promise<void> => flush?.() ?? Promise.resolve()
export const hasHostCopy = (): boolean => flush !== null
export const uninstallHostCopyForTests = (): void => undo?.()

export async function installHostCopy(
  call: Call,
  onProblem: (error: unknown) => void
): Promise<void> {
  const storage = window.localStorage
  const kept = await call<Kept>('preferences.load', undefined, 15_000).catch((error: unknown) => {
    onProblem(error)
    return null
  })
  // What the host has, as far as this page knows.
  let settings = defaults()
  let ui: Values = {}
  const changed = new Set<string>()
  if (kept?.known) {
    for (const key of keysOf(storage)) {
      if (isItem(key) && !(key in kept.items)) {
        storage.removeItem(key)
      }
    }
    for (const [key, value] of Object.entries(kept.items)) {
      storage.setItem(key, value)
    }
    if (Object.keys(kept.settings).length > 0) {
      // With the defaults, which carry the marks that this is no document of an earlier release.
      settings = { ...settings, ...kept.settings }
      storage.setItem(SETTINGS_STORAGE_KEY, JSON.stringify(settings))
    } else {
      storage.removeItem(SETTINGS_STORAGE_KEY)
    }
    ui = kept.ui
    storage.setItem(UI_STORAGE_KEY, JSON.stringify(ui))
  } else if (kept) {
    for (const key of keysOf(storage)) {
      changed.add(key)
    }
  }

  function take(): { change: Change; settle: () => void; restore: () => void } | null {
    const keys = [...changed]
    changed.clear()
    const nextSettings = keys.includes(SETTINGS_STORAGE_KEY)
      ? parse(storage.getItem(SETTINGS_STORAGE_KEY))
      : null
    const nextUi = keys.includes(UI_STORAGE_KEY) ? parse(storage.getItem(UI_STORAGE_KEY)) : null
    const change: Change = {
      settings: nextSettings
        ? difference(settings, nextSettings, NOT_FROM_THE_PAGE)
        : { set: {}, unset: [] },
      ui: nextUi ? difference(ui, nextUi) : { set: {}, unset: [] },
      items: Object.fromEntries(keys.filter(isItem).map((key) => [key, storage.getItem(key)]))
    }
    if (
      [
        change.settings.set,
        change.settings.unset,
        change.ui.set,
        change.ui.unset,
        change.items
      ].every((part) => Object.keys(part).length === 0)
    ) {
      return null
    }
    return {
      change,
      settle: () => {
        settings = nextSettings ?? settings
        ui = nextUi ?? ui
      },
      restore: () => keys.forEach((key) => changed.add(key))
    }
  }

  let tail: Promise<void> = Promise.resolve()
  let timer: ReturnType<typeof setTimeout> | undefined
  const send = async (): Promise<void> => {
    clearTimeout(timer)
    timer = undefined
    if (!kept) {
      throw new Error('The settings could not be read from the host, so changes are not kept.')
    }
    const work = take()
    if (!work) {
      return
    }
    try {
      await call('preferences.save', work.change, 15_000)
      work.settle()
    } catch (error) {
      // Kept in this browser meanwhile, and sent again with the next change.
      work.restore()
      onProblem(error)
      throw error
    }
  }
  const flushNow = (): Promise<void> => {
    const result = tail.then(send)
    tail = result.catch(() => {})
    return result
  }
  const note = (key: string): void => {
    changed.add(key)
    // Several writes of one action go together. The last workspace is written often and may wait.
    timer ??= setTimeout(() => void flushNow().catch(() => {}), isItem(key) ? 250 : 0)
  }

  const { setItem, removeItem } = Storage.prototype
  Storage.prototype.setItem = function (key: string, value: string) {
    const before = this === storage ? this.getItem(key) : null
    setItem.call(this, key, value)
    if (this === storage && before !== String(value)) {
      note(String(key))
    }
  }
  Storage.prototype.removeItem = function (key: string) {
    const had = this === storage && this.getItem(key) !== null
    removeItem.call(this, key)
    if (had) {
      note(String(key))
    }
  }
  const leave = (): void => void flushNow().catch(() => {})
  window.addEventListener('pagehide', leave)
  flush = flushNow
  undo = () => {
    Object.assign(Storage.prototype, { setItem, removeItem })
    window.removeEventListener('pagehide', leave)
    clearTimeout(timer)
    flush = undo = null
  }
  if (changed.size > 0) {
    timer = setTimeout(leave, 0)
  }
}
