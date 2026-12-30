export type ProjectPageId = 'goals' | 'criteria' | 'progress' | 'index'
export type ProjectPagesReply = {
  status: 'unavailable' | 'unpaired' | 'mismatch' | 'changed' | 'ready' | 'missing'
  pages?: { id: ProjectPageId; file: string }[]
  text?: string
}

export type WindowRecording = { recording: boolean; count: number; failed: boolean }
export type WindowPermission = 'accessibility' | 'screen'
export type WindowPermissions = {
  mac: boolean
  accessibility: 'granted' | 'pending' | 'unknown'
  screen: 'granted' | 'denied' | 'restricted' | 'not-determined' | 'unknown'
  activity: WindowRecording
}
export type LocalGuideBridge = {
  automatic: boolean
  permissions: () => Promise<WindowPermissions>
  openPermission: (kind: WindowPermission) => Promise<boolean>
  github: (
    checkSignIn: boolean
  ) => Promise<'installed' | 'missing' | 'connected' | 'unconfirmed' | 'unknown'>
  pickSound: () => Promise<string | null>
  customSound: () => Promise<string | null>
  activity: (action: 'start' | 'stop' | 'clear' | 'review') => Promise<
    WindowRecording & {
      frames?: { at: number; image: string }[]
    }
  >
  onActivity: (listener: (activity: WindowRecording) => void) => () => void
}

/** What the Murcott window does for its page (shell/window/preload.cjs). Absent in a plain browser. */
export type MurcottWindowBridge = {
  guide?: LocalGuideBridge
  /** The person's languages as set in macOS, best liked first. */
  languages?: readonly string[]
  firstRun?: {
    due: boolean
    claim: () => Promise<boolean>
    cardShown: () => Promise<void>
    stage?: (
      request:
        | { kind: 'start'; grid: Float32Array; effects: Float64Array }
        | { kind: 'pointer'; inside: boolean }
        | { kind: 'place'; frame: number[] }
        | { kind: 'ready' }
    ) => Promise<{ dock: number; warp: boolean } | undefined>
  }
  /** Where a file dragged in is on this computer; empty for one that is on no disk. */
  pathOf?: (file: File) => string
  pickLocalProject?: () => Promise<string | null>
  confirmItem?: (request: { uid: string; text: string }) => Promise<string | false | null>
  board?: (request: Record<string, unknown>) => Promise<unknown>
  onBoardChanged?: (listener: () => void) => () => void
  projectPages?: (request: {
    environmentId: string
    project: string
    action: 'state' | 'choose' | 'read' | 'forget'
    page?: ProjectPageId
  }) => Promise<ProjectPagesReply>
  openExternal: (url: string) => Promise<{ ok: true } | { ok: false; reason: string }>
  /** The window is shown and has the keyboard. */
  inFront: () => Promise<boolean>
  /** Answers when macOS has shown it, or with the reason it was not. */
  notify: (request: {
    id?: string
    title: string
    body: string
    silent?: boolean
    target?: MurcottNotificationTarget | null
  }) => Promise<{
    delivered: boolean
    reason?: 'blocked-by-system' | 'not-displayed' | 'not-supported' | 'invalid-request'
  }>
  dismiss: (ids: string[]) => Promise<number>
  support: () => Promise<{ supported: boolean; last: 'delivered' | 'blocked' | null }>
  openNotificationSettings: () => Promise<void>
  setBadge: (count: number) => Promise<void>
  /** Answers whether the computer is held awake now. */
  keepAwake: (on: boolean) => Promise<boolean>
  onNotificationClick: (listener: (target: MurcottNotificationTarget) => void) => () => void
}

/** Where a click on a notification leads. */
export type MurcottNotificationTarget = { worktreeId: string; paneKey: string; isChat: boolean }

export function windowBridge(): MurcottWindowBridge | null {
  return (window as unknown as { murcottWindow?: MurcottWindowBridge }).murcottWindow ?? null
}
