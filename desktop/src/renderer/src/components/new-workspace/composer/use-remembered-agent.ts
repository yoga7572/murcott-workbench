import { useCallback } from 'react'
import { appStoreActions } from '@/store/actions'
import type { GlobalSettings } from '../../../../../shared/settings/global-settings-types'
import type { TuiAgent } from '../../../../../shared/agent-launch/catalog/tui-agent'

type Preferred = TuiAgent | 'blank' | null

/** Preselects the agent picked last time, unless the default was changed since or it can't be started any more. */
export function useRememberedAgent(
  settings: GlobalSettings | null,
  defaultTuiAgent: Preferred | undefined,
  /** What a preference comes to with the agents this host has. */
  pick: (preferred: Preferred) => TuiAgent | null
): {
  preferredQuickAgent: TuiAgent | null
  rememberAgent: (agent: TuiAgent | null) => void
} {
  const over = defaultTuiAgent ?? null
  const kept = settings?.newWorkspaceAgent
  const remembered = kept && kept.over === over ? kept.agent : null
  const picked = remembered ? pick(remembered) : null
  const rememberAgent = useCallback(
    (agent: TuiAgent | null): void => {
      void appStoreActions.updateSettings({ newWorkspaceAgent: { agent: agent ?? 'blank', over } })
    },
    [over]
  )
  return {
    preferredQuickAgent: remembered && (picked ?? 'blank') === remembered ? picked : pick(over),
    rememberAgent
  }
}
