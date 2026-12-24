import type { IpcMainInvokeEvent } from 'electron'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { Store } from '../../persistence/loading-store/store'
import type { MurcottAccountService } from '../../murcott-profiles/murcott-account-service'
import type { IpcHandleRegistrar } from '../lazy-ipc-handle-group'
import { registerMurcottProfileActionHandlers } from './murcott-profile-action-handlers'

const { quitProcess, transferMurcottProfileProject, pendingMove, showMessageBox, fromWebContents } =
  vi.hoisted(() => ({
    quitProcess: vi.fn(),
    transferMurcottProfileProject: vi.fn(),
    pendingMove: { value: false },
    showMessageBox: vi.fn(),
    fromWebContents: vi.fn()
  }))

vi.mock('electron', () => ({
  app: {},
  ipcMain: { handle: vi.fn() },
  BrowserWindow: { fromWebContents },
  dialog: { showMessageBox }
}))
vi.mock('../../i18n/main-i18n', () => ({
  translateMain: (_key: string, fallback: string) => fallback
}))
vi.mock('../../murcott-profiles/profile-index-store', () => ({
  getMurcottProfileListState: () => ({ activeProfileId: 'current', profiles: [] }),
  setActiveMurcottProfile: () => {}
}))
vi.mock('../../murcott-profiles/managed-policy/managed-policy-state', () => ({
  isSignInRequiredByManagedPolicy: () => false
}))
vi.mock('../../murcott-profiles/storage/profile-persistence-deadline', () => ({
  flushActiveProfileBeforeRelaunch: async () => {},
  flushActiveProfileBeforeFileMutation: async () => ({ resume: async () => {} })
}))
vi.mock('../../murcott-profiles/profile-storage-paths', () => ({
  getProfileUserDataPath: () => '/user-data',
  hasMurcottProfileStateDatabase: () => true
}))
vi.mock('../../murcott-profiles/project-transfer/profile-project-move-intent', () => ({}))
vi.mock('../../murcott-profiles/project-transfer/profile-project-move-record', () => ({
  profileHasPendingProjectMove: () => pendingMove.value
}))
vi.mock('../../murcott-profiles/project-transfer/profile-project-transfer', () => ({
  transferMurcottProfileProject
}))
vi.mock('../../startup/quit/app-relaunch', () => ({
  relaunchApp: () => {
    throw new TypeError('relaunch unavailable')
  }
}))
vi.mock('../../startup/quit/process-quit-request', () => ({ quitProcess }))

type Handler = (event: IpcMainInvokeEvent, ...args: unknown[]) => unknown

const moveArgs = {
  sourceProfileId: 'current',
  targetProfileId: 'next',
  repoId: 'repo',
  mode: 'move'
}
const visibleWindow = { isVisible: () => true }

function registerHandlers(): { handlers: Map<string, Handler>; event: IpcMainInvokeEvent } {
  const handlers = new Map<string, Handler>()
  const registrar: IpcHandleRegistrar = {
    handle: (channel, handler) => {
      handlers.set(channel, handler)
    }
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the handlers only hand the store to mocked flushes.
  registerMurcottProfileActionHandlers({} as Store, {} as MurcottAccountService, {}, registrar)
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the handlers only read sender.isDestroyed and sender.send.
  const event = {
    sender: { isDestroyed: () => false, send: vi.fn() }
  } as unknown as IpcMainInvokeEvent
  return { handlers, event }
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout'] })
  quitProcess.mockReset()
  showMessageBox.mockReset()
  fromWebContents.mockReset()
  pendingMove.value = false
})

afterEach(() => {
  vi.useRealTimers()
})

it('tells the user to reopen Murcott before quitting a switch whose relaunch fails', async () => {
  fromWebContents.mockReturnValue(visibleWindow)
  let dismiss!: () => void
  showMessageBox.mockReturnValue(new Promise<void>((resolve) => (dismiss = resolve)))
  const { handlers, event } = registerHandlers()

  await expect(
    handlers.get('murcottProfiles:switch')!(event, { profileId: 'next' })
  ).resolves.toEqual({
    status: 'relaunch-failed'
  })
  expect(event.sender.send).toHaveBeenCalledExactlyOnceWith('app:restart-committed')
  expect(showMessageBox).toHaveBeenCalledExactlyOnceWith(
    visibleWindow,
    expect.objectContaining({ message: 'Profile switched', detail: 'Reopen Murcott to finish.' })
  )
  await vi.advanceTimersByTimeAsync(1000)
  expect(quitProcess).not.toHaveBeenCalled()

  dismiss()
  await vi.advanceTimersByTimeAsync(150)
  expect(quitProcess).toHaveBeenCalledOnce()
})

it('quits without a notice when no visible window can show it', async () => {
  fromWebContents.mockReturnValue(null)
  const { handlers, event } = registerHandlers()

  await expect(
    handlers.get('murcottProfiles:switch')!(event, { profileId: 'next' })
  ).resolves.toEqual({
    status: 'relaunch-failed'
  })
  await vi.advanceTimersByTimeAsync(150)
  expect(showMessageBox).not.toHaveBeenCalled()
  expect(quitProcess).toHaveBeenCalledOnce()
})

it('tells the user to reopen Murcott after an active project move whose relaunch fails', async () => {
  fromWebContents.mockReturnValue(visibleWindow)
  showMessageBox.mockResolvedValue({ response: 0 })
  transferMurcottProfileProject.mockReturnValueOnce({ status: 'transferred', mode: 'move' })
  const { handlers, event } = registerHandlers()

  await expect(handlers.get('murcottProfiles:transferProject')!(event, moveArgs)).resolves.toEqual({
    status: 'transferred',
    mode: 'move',
    appExit: 'relaunch-failed'
  })
  expect(showMessageBox).toHaveBeenCalledExactlyOnceWith(
    visibleWindow,
    expect.objectContaining({ message: 'Project moved' })
  )
  await vi.advanceTimersByTimeAsync(150)
  expect(quitProcess).toHaveBeenCalledOnce()
})

it('keeps the transfer error when recovery cannot register a relaunch', async () => {
  fromWebContents.mockReturnValue(visibleWindow)
  transferMurcottProfileProject.mockImplementationOnce(() => {
    pendingMove.value = true
    throw new Error('transfer_failed')
  })
  const { handlers, event } = registerHandlers()

  await expect(handlers.get('murcottProfiles:transferProject')!(event, moveArgs)).rejects.toThrow(
    'transfer_failed'
  )
  await vi.advanceTimersByTimeAsync(150)
  expect(showMessageBox).not.toHaveBeenCalled()
  expect(quitProcess).toHaveBeenCalledOnce()
})
