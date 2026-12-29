import { useEffect, useRef, useState } from 'react'
import { useTranslate } from '@/i18n/use-translate'
import {
  canAskAside,
  openTaskTerminal,
  readTerminalTail,
  type TaskTerminalTail
} from '@/lib/task-catalog'
import { revealTerminalPane } from '@/lib/workspace/activation/reveal-terminal-pane'
import { webTerminalMirroredTabId } from '@/runtime/hosted-terminals/placement/web-session-terminal-placement'
import { useAppStore } from '@/store/index'
import { subscribeAppStoreKeys } from '@/store/use-app-store-keys'
import { toRuntimeExecutionHostId } from '../../../../shared/execution-host/execution-host'
import type { DispatchCard } from './task-contract'
import { useTaskLineContext } from './task-line-context'
import { describeTaskReadFailure } from './task-refusal-copy'

/** A received dispatch may still have a live terminal. The host checks its identity on each click. */
export const hasSeatTerminal = (dispatch: DispatchCard): boolean =>
  dispatch.waiting !== null || ['opened', 'sent', 'ended', 'received'].includes(dispatch.stage)

// The open RPC can beat the tab snapshot. Revealing too early opens the previous shell and
// still reports success. Stay on the task until this host's exact tab and pane have arrived.
type TaskPane = { executionHostId: string; worktreeId: string; tabId: string; leafId: string }
function taskPaneReady({ executionHostId, worktreeId, tabId, leafId }: TaskPane): boolean {
  const state = useAppStore.getState()
  return (
    !!state.terminalLayoutsByTabId[tabId]?.ptyIdsByLeafId?.[leafId] &&
    !!state.unifiedTabsByWorktree[worktreeId]?.some(
      (tab) =>
        tab.id === tabId &&
        tab.contentType === 'terminal' &&
        tab.executionHostId === executionHostId
    )
  )
}

async function waitForTaskTerminal(target: TaskPane, signal: AbortSignal): Promise<boolean> {
  if (taskPaneReady(target)) {
    return true
  }
  return new Promise((resolve) => {
    const finish = (found: boolean): void => {
      unsubscribe()
      clearTimeout(timer)
      signal.removeEventListener('abort', cancel)
      resolve(found)
    }
    const cancel = (): void => finish(false)
    const timer = setTimeout(cancel, 10000)
    const check = (): void => {
      if (taskPaneReady(target)) {
        finish(true)
      }
    }
    const unsubscribe = subscribeAppStoreKeys(
      ['unifiedTabsByWorktree', 'terminalLayoutsByTabId'],
      check
    )
    signal.addEventListener('abort', cancel)
    check()
  })
}

/** Either reveal this dispatch's existing terminal, or explicitly open an empty shell in the
 * candidate checkout. The renderer never chooses a terminal handle, working folder or command. */
export function useTaskTerminal(
  target: { task: string; ref: string; aside?: true } | { task: string; cand: string }
): {
  open: () => Promise<void>
  busy: boolean
  problem: string | null
  tail: TaskTerminalTail | null
} {
  const { project } = useTaskLineContext()
  const t = useTranslate()
  const [busy, setBusy] = useState(false)
  const [problem, setProblem] = useState<string | null>(null)
  const [tail, setTail] = useState<TaskTerminalTail | null>(null)
  const pending = useRef<AbortController | null>(null)
  const targetId = 'ref' in target ? target.ref : target.cand
  useEffect(() => {
    setBusy(false)
    setProblem(null)
    setTail(null)
    return () => pending.current?.abort()
  }, [project.environmentId, project.projectId, target.task, targetId])
  const open = async (): Promise<void> => {
    pending.current?.abort()
    const request = new AbortController()
    pending.current = request
    const { signal } = request
    setBusy(true)
    setProblem(null)
    setTail(null)
    try {
      const tab = await openTaskTerminal(project, target)
      if (signal.aborted) {
        return
      }
      if (tab) {
        const pane = {
          executionHostId: toRuntimeExecutionHostId(project.environmentId),
          worktreeId: tab.worktree,
          tabId: webTerminalMirroredTabId(tab.tabId),
          leafId: tab.leafId
        }
        const ready = await waitForTaskTerminal(pane, signal)
        if (signal.aborted) {
          return
        }
        const verified =
          ready &&
          (!('ref' in target && target.aside) ||
            (await canAskAside(project, target.task, target.ref)) === true)
        if (signal.aborted || (verified && taskPaneReady(pane) && revealTerminalPane(pane))) {
          return
        }
      }
      if ('ref' in target && target.aside) {
        setProblem(
          t(
            'components.murcottTasks.btw.unavailable',
            'The original Claude Code terminal is not available for this question. Nothing was sent.'
          )
        )
        return
      }
      setProblem(
        tab
          ? t(
              'components.murcottTasks.dispatch.notVisible',
              'The tab is available in the project workspace. This window could not show it.'
            )
          : t(
              'components.murcottTasks.dispatch.terminalMissing',
              'The host cannot find a live terminal for this dispatch.'
            )
      )
      if ('ref' in target && !target.aside) {
        const snapshot = await readTerminalTail(project, target.task, target.ref)
        if (!signal.aborted) {
          setTail(snapshot)
        }
      }
    } catch (error) {
      if (!signal.aborted) {
        setProblem(describeTaskReadFailure(t, error))
      }
    } finally {
      if (!signal.aborted) {
        pending.current = null
        setBusy(false)
      }
    }
  }
  return { open, busy, problem, tail }
}
