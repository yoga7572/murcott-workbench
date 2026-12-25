import type { ILinkProvider } from '@xterm/xterm'
import type { RuntimeTerminalPathResolution } from '../../../../../shared/terminal/runtime-terminal-file-path'
import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import { toRuntimeWorktreeSelector } from '@/runtime/rpc/targets/runtime-worktree-selector'
import { mergePaneCwdFromOsc7, type PaneCwdMap } from '../layout/split/resolve-split-cwd'

const ASK_TIMEOUT_MS = 1_000

export function resolvePaneLinkCwd(
  paneCwdMap: PaneCwdMap,
  paneId: number,
  fallbackCwd: string
): string {
  return paneCwdMap.get(paneId)?.cwd ?? fallbackCwd
}

/**
 * Asks the host which folder the pane is in now and notes it, so that a name printed after `cd` is
 * looked up there. A shell that reports its folder itself (OSC 7) is not asked about; zsh on macOS
 * does so only in Apple's own terminal.
 */
export async function refreshPaneLinkCwd(
  paneCwdMap: PaneCwdMap,
  paneId: number,
  source: { environmentId: string | null; terminal: string | null; worktreeId: string }
): Promise<void> {
  const { environmentId, terminal, worktreeId } = source
  if (paneCwdMap.get(paneId)?.confirmed || !environmentId || !terminal) {
    return
  }
  try {
    const here = await callRuntimeRpc<RuntimeTerminalPathResolution>(
      { kind: 'environment', environmentId },
      'files.resolveTerminalPath',
      { worktree: toRuntimeWorktreeSelector(worktreeId), pathText: '.', terminal },
      { timeoutMs: ASK_TIMEOUT_MS }
    )
    const existing = paneCwdMap.get(paneId)
    if (here.isDirectory && here.absolutePath && !existing?.confirmed) {
      paneCwdMap.set(paneId, mergePaneCwdFromOsc7(existing, here.absolutePath, false))
    }
  } catch {
    // The folder known so far still serves.
  }
}

/** Links of a row are looked for once the folder is up to date. `refresh` never rejects. */
export function withFreshPaneCwd(
  provider: ILinkProvider,
  refresh: (() => Promise<void>) | undefined
): ILinkProvider {
  return refresh
    ? {
        provideLinks: (row, callback) => {
          void refresh().then(() => provider.provideLinks(row, callback))
        }
      }
    : provider
}
