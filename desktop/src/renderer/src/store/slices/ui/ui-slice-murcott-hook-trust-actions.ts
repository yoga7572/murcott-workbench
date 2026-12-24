import { toast } from 'sonner'
import { translate } from '@/i18n/i18n'
import type { UISlice, UISliceGet, UISliceSet } from './ui-slice-contract'
import type { UiMutateMurcottHookTrustParams } from '../../../../../shared/rpc-contract/client-ui/client-ui-hook-trust-params'
import type { PersistedTrustedMurcottHooks } from '../../../../../shared/workspace-setup/murcott-yaml-hook-types'
import { getRepoExecutionHostId } from '../../../../../shared/execution-host/execution-host'
import {
  applyMurcottHookTrustMutation,
  isPairedRuntimeHostId,
  syncPairedHostMurcottHookTrustMutation
} from '../../../runtime/repo-hooks/remote-murcott-hook-trust'
import { sanitizeTrustedMurcottHooks } from './ui-slice-hydration-sanitizers'

async function restoreLocalHookTrustFromHost(
  set: UISliceSet,
  fallback: PersistedTrustedMurcottHooks
): Promise<void> {
  try {
    const uiGet = typeof window !== 'undefined' ? window.api?.ui?.get : undefined
    if (typeof uiGet === 'function') {
      const ui = await uiGet()
      set({ trustedMurcottHooks: sanitizeTrustedMurcottHooks(ui?.trustedMurcottHooks) })
      return
    }
  } catch {
    // Fall back to pre-mutation snapshot if reading host UI fails.
  }
  set({ trustedMurcottHooks: fallback })
}

function showLocalSaveError(silent?: boolean): void {
  if (silent) {
    return
  }
  toast.error(
    translate('worktree.archiveTrust.saveFailed', "Couldn't save murcott.yaml approval."),
    {
      description: translate(
        'worktree.archiveTrust.saveFailedDescription',
        'Check that the repository host is reachable, then try again.'
      )
    }
  )
}

function persistLocalHookTrustMutation(
  set: UISliceSet,
  mutation: UiMutateMurcottHookTrustParams,
  options?: { silent?: boolean; force?: boolean }
): Promise<PersistedTrustedMurcottHooks | null> | undefined {
  const runtimeCall = typeof window !== 'undefined' ? window.api?.runtime?.call : undefined
  if (typeof runtimeCall === 'function') {
    let previousLocal: PersistedTrustedMurcottHooks = {}
    if (mutation.action === 'clear') {
      // Clear optimistically (fail-closed); approvals wait until durable persistence confirms.
      set((s) => {
        previousLocal = s.trustedMurcottHooks
        const next = applyMurcottHookTrustMutation(s.trustedMurcottHooks, mutation)
        return next === s.trustedMurcottHooks ? s : { trustedMurcottHooks: next }
      })
    } else {
      set((s) => {
        previousLocal = s.trustedMurcottHooks
        return s
      })
    }
    return runtimeCall({ method: 'ui.mutateMurcottHookTrust', params: mutation })
      .then(async (response) => {
        if (response && typeof response === 'object' && 'ok' in response && response.ok) {
          const result = 'result' in response ? response.result : undefined
          const ui =
            result &&
            typeof result === 'object' &&
            'ui' in result &&
            result.ui &&
            typeof result.ui === 'object'
              ? result.ui
              : undefined
          const persisted = sanitizeTrustedMurcottHooks(
            ui && 'trustedMurcottHooks' in ui ? ui.trustedMurcottHooks : undefined
          )
          set({ trustedMurcottHooks: persisted })
          return persisted
        }
        await restoreLocalHookTrustFromHost(set, previousLocal)
        showLocalSaveError(options?.silent)
        return null
      })
      .catch(async (error) => {
        console.error('[murcott-hook-trust] failed to persist local trust:', error)
        await restoreLocalHookTrustFromHost(set, previousLocal)
        showLocalSaveError(options?.silent)
        return null
      })
  }
  if (options?.force && mutation.action === 'clear') {
    // Derive forced desktop clears from authoritative desktop UI so an incomplete hydrated
    // renderer map cannot delete unrelated approvals or restore revoked entries.
    let previousLocal: PersistedTrustedMurcottHooks = {}
    set((s) => {
      previousLocal = s.trustedMurcottHooks
      const next = applyMurcottHookTrustMutation(s.trustedMurcottHooks, mutation)
      return next === s.trustedMurcottHooks ? s : { trustedMurcottHooks: next }
    })
    const uiGet = typeof window !== 'undefined' ? window.api?.ui?.get : undefined
    if (typeof uiGet === 'function') {
      return uiGet()
        .then(async (ui) => {
          const persisted = sanitizeTrustedMurcottHooks(ui?.trustedMurcottHooks)
          const next = applyMurcottHookTrustMutation(persisted, mutation)
          if (next === persisted) {
            set({ trustedMurcottHooks: persisted })
            return persisted
          }
          await window.api.ui.set({ trustedMurcottHooks: next })
          set({ trustedMurcottHooks: next })
          return next
        })
        .catch(async (error) => {
          console.error('[murcott-hook-trust] failed to persist local trust:', error)
          await restoreLocalHookTrustFromHost(set, previousLocal)
          showLocalSaveError(options?.silent)
          return null
        })
    }
    const nextFallback = applyMurcottHookTrustMutation(previousLocal, mutation)
    if (nextFallback === previousLocal) {
      return Promise.resolve(previousLocal)
    }
    return window.api.ui
      .set({ trustedMurcottHooks: nextFallback })
      .then(() => nextFallback)
      .catch(async (error) => {
        console.error('[murcott-hook-trust] failed to persist local trust:', error)
        await restoreLocalHookTrustFromHost(set, previousLocal)
        showLocalSaveError(options?.silent)
        return null
      })
  }
  let previousLocal: PersistedTrustedMurcottHooks = {}
  let nextLocal: PersistedTrustedMurcottHooks | null = null
  set((s) => {
    previousLocal = s.trustedMurcottHooks
    const next = applyMurcottHookTrustMutation(s.trustedMurcottHooks, mutation)
    if (next === s.trustedMurcottHooks) {
      return s
    }
    nextLocal = next
    return { trustedMurcottHooks: next }
  })
  if (nextLocal === null) {
    return undefined
  }
  const submitted = nextLocal
  return window.api.ui
    .set({ trustedMurcottHooks: submitted })
    .then(() => submitted)
    .catch(async (error) => {
      console.error('[murcott-hook-trust] failed to persist local trust:', error)
      await restoreLocalHookTrustFromHost(set, previousLocal)
      showLocalSaveError(options?.silent)
      return null
    })
}

export function createMurcottHookTrustActions(
  set: UISliceSet,
  get: UISliceGet
): Pick<
  UISlice,
  | 'trustedMurcottHooks'
  | 'markMurcottHookScriptConfirmed'
  | 'markMurcottHookRepoAlwaysTrusted'
  | 'clearMurcottHookTrustForRepo'
> {
  return {
    trustedMurcottHooks: {},
    markMurcottHookScriptConfirmed: (repoId, kind, contentHash, hostId, options) => {
      const mutation: UiMutateMurcottHookTrustParams = {
        action: 'confirm',
        repoId,
        kind,
        contentHash
      }
      if (isPairedRuntimeHostId(hostId)) {
        return syncPairedHostMurcottHookTrustMutation(hostId, mutation, options)
      }
      return persistLocalHookTrustMutation(set, mutation)
    },
    markMurcottHookRepoAlwaysTrusted: (repoId, hostId, options) => {
      const mutation: UiMutateMurcottHookTrustParams = { action: 'alwaysTrust', repoId }
      if (isPairedRuntimeHostId(hostId)) {
        return syncPairedHostMurcottHookTrustMutation(hostId, mutation, options)
      }
      return persistLocalHookTrustMutation(set, mutation)
    },
    clearMurcottHookTrustForRepo: (repoId, hostId, options) => {
      const mutation: UiMutateMurcottHookTrustParams = { action: 'clear', repoId }
      if (isPairedRuntimeHostId(hostId)) {
        // Also sweep any legacy pre-1.4.313 desktop trust residue whenever no local/SSH repo shares
        // this ID so relayed mobile archive checks cannot keep honoring a revoked approval.
        const hasDesktopRepoWithSameId = get().repos.some(
          (repo) => repo.id === repoId && !isPairedRuntimeHostId(getRepoExecutionHostId(repo))
        )
        const serverClear = syncPairedHostMurcottHookTrustMutation(hostId, mutation, options)
        if (hasDesktopRepoWithSameId) {
          return serverClear
        }
        const desktopClear = persistLocalHookTrustMutation(set, mutation, {
          silent: options?.silent,
          force: true
        })
        return Promise.all([serverClear, desktopClear ?? Promise.resolve({})]).then(
          ([serverResult, desktopResult]) =>
            serverResult !== null && desktopResult !== null ? serverResult : null
        )
      }
      return persistLocalHookTrustMutation(set, mutation, options)
    }
  }
}
