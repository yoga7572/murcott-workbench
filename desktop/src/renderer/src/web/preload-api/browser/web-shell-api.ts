import type { PreloadApi } from '../../../../../preload/api-types'
import type {
  ShellOpenExternalEditorResult,
  ShellOpenFileResult,
  ShellOpenLocalPathResult
} from '../../../../../shared/shell/opening/shell-open-types'
import { resolveOpenInEditorCommand } from '../../../../../main/external-editors/open-in-editor-command'
import { holdBrowserAttachmentFiles } from '@/lib/files/drop/browser-attachment-files'
import { callRuntimeResult } from '../../runtime/client/web-runtime-calls'
import { windowBridge } from '../../window-bridge'
import { getStoredSettings } from '../preferences/web-preferences-store'

/** The files are on this computer, and the host hands them to its system (core/desk/open.mjs). */
async function askDesk<T>(method: string, params: unknown, failed: T): Promise<T> {
  try {
    return await callRuntimeResult<T>(method, params, 30_000)
  } catch (error) {
    console.warn(`[shell] ${method} was not answered:`, error)
    return failed
  }
}

const LAUNCH_FAILED = { ok: false, reason: 'launch-failed' } as const

const pathsExistOnThisComputer = (paths: string[]): Promise<boolean[]> =>
  askDesk(
    'desk.exists',
    { paths },
    paths.map(() => false)
  )

/** Rejects when it was not opened, so that the caller's own message of failure appears. */
async function openUrlInSystemBrowser(url: string): Promise<void> {
  const bridge = windowBridge()
  if (!bridge) {
    window.open(url, '_blank', 'noopener,noreferrer')
    return
  }
  const result = await bridge.openExternal(url)
  if (!result.ok) {
    throw new Error(`The link was not opened: ${result.reason}`)
  }
}

/** The browser's file picker; resolves empty when the user cancels it. */
function pickBrowserFiles(): Promise<File[]> {
  return new Promise((resolve) => {
    const input = document.createElement('input')
    input.type = 'file'
    input.multiple = true
    input.addEventListener('change', () => resolve(Array.from(input.files ?? [])), { once: true })
    input.addEventListener('cancel', () => resolve([]), { once: true })
    input.click()
  })
}

function pathOfFileUri(uri: string): string | null {
  try {
    const url = new URL(uri)
    const here = url.protocol === 'file:' && (url.host === '' || url.host === 'localhost')
    return here ? decodeURIComponent(url.pathname) : null
  } catch {
    return null
  }
}

export function createShellApi(): NonNullable<Partial<PreloadApi>['shell']> {
  const openFile = (path: string): Promise<ShellOpenFileResult> =>
    askDesk<ShellOpenFileResult>('desk.openFile', { path }, 'failed')
  const openInFileManager = (path: string): Promise<ShellOpenLocalPathResult> =>
    askDesk<ShellOpenLocalPathResult>('desk.reveal', { path }, LAUNCH_FAILED)
  return {
    openPath: async (path) => {
      await openInFileManager(path)
    },
    openInFileManager: (path) => openInFileManager(path),
    openInExternalEditor: async (request) => {
      if (request.connectionId?.trim()) {
        return { ok: false, reason: 'ssh-target-not-found' }
      }
      const command = resolveOpenInEditorCommand(request, getStoredSettings().openInApplications)
      return command === null
        ? LAUNCH_FAILED
        : askDesk<ShellOpenExternalEditorResult>(
            'desk.openEditor',
            { path: request.path, command },
            LAUNCH_FAILED
          )
    },
    openUrl: openUrlInSystemBrowser,
    // A script is not run; without a tab to show it in, Finder shows where it is.
    openFilePath: async (path) => {
      const result = await openFile(path)
      return result === 'open-in-editor' ? (await openInFileManager(path)).ok : result !== 'failed'
    },
    openFileUri: async (uri) => {
      const path = pathOfFileUri(uri)
      return path === null ? 'failed' : openFile(path)
    },
    pathExists: async (path) => (await pathsExistOnThisComputer([path]))[0] ?? false,
    pathsExist: (paths) => pathsExistOnThisComputer(paths),
    pickAttachment: () => Promise.resolve(null),
    // Tokens for the picked files, which the chat upload reads; a browser has no file paths.
    pickAttachments: async () => holdBrowserAttachmentFiles(await pickBrowserFiles()),
    pickImage: () => Promise.resolve(null),
    pickRepoIconImage: () => Promise.resolve(null),
    pickAudio: () => windowBridge()?.guide?.pickSound() ?? Promise.resolve(null),
    pickDirectory: () => Promise.resolve(null)
  }
}
