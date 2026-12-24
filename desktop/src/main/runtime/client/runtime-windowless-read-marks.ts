import { activityMarkRegistryForStore } from './activity-marks/activity-mark-registry'
import { publishEveryonesActivityMarkChanges } from './activity-marks/teammate-activity-marks'
import {
  getCommittedStoreTrustedMurcottHooks,
  mutateStoreTrustedMurcottHooks,
  updateStoreUIWithHookTrust
} from './mutate-trusted-murcott-hooks'
import { MurcottRuntimeWithPtyForegroundProcessReads } from './runtime-client-state'
import type { ActivityMarks } from '../../../shared/agent-status/activity-marks/activity-mark-patch'
import type { PersistedUIState } from '../../../shared/murcott-profiles/persisted-ui-state-types'
import type { PersistedTrustedMurcottHooks } from '../../../shared/workspace-setup/murcott-yaml-hook-types'
import type { UiMutateMurcottHookTrustParams } from '../../../shared/rpc-contract/client-ui/client-ui-hook-trust-params'

/** While no desktop window publishes Agents-list verdicts, murcottd answers read state from its own activity marks. */
export abstract class MurcottRuntimeWithWindowlessReadMarks extends MurcottRuntimeWithPtyForegroundProcessReads {
  /** The host's activity marks while no window owns verdicts (not even withheld during reload); null otherwise. */
  readWindowlessMarks(): ActivityMarks | null {
    if (this.agentList.hasPublication()) {
      return null
    }
    return activityMarkRegistryForStore(this.store)?.marks() ?? null
  }

  getCommittedTrustedMurcottHooks(): PersistedTrustedMurcottHooks {
    return getCommittedStoreTrustedMurcottHooks(this.store)
  }

  async mutateMurcottHookTrust(params: UiMutateMurcottHookTrustParams): Promise<PersistedUIState> {
    if (!this.store) {
      throw new Error('runtime_unavailable')
    }
    await mutateStoreTrustedMurcottHooks(this.store, params)
    return this.getUIState()
  }

  async updateUIStateWithHookTrust(updates: Partial<PersistedUIState>): Promise<PersistedUIState> {
    if (!this.store) {
      throw new Error('runtime_unavailable')
    }
    await updateStoreUIWithHookTrust(this.store, updates)
    return this.getUIState()
  }

  protected wireActivityMarkChanges(): void {
    publishEveryonesActivityMarkChanges(this.store, (event, paneKeys) => {
      this.emitClientEvent(event)
      if (!event.accountId) {
        this.agentList.noteMarksChanged(paneKeys ?? null)
      }
    })
  }
}
