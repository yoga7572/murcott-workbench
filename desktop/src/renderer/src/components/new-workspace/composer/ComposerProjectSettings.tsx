import React, { useCallback, useEffect, useId, useImperativeHandle, useRef, useState } from 'react'
import { toast } from 'sonner'
import { translate } from '@/i18n/i18n'
import { useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import { appStoreActions } from '@/store/actions'
import { PROPERTY_KEY_CLASS, PROPERTY_ROW_CLASS } from './composer-property-row'
import {
  AddSharedPathButton,
  SharedPathChips,
  useSharedPathsEditor
} from '@/components/settings/repository/worktrees/shared-paths-editor'
import { LocalCommandSourceNotice } from '@/components/settings/repository/hooks/RepositoryHookScriptSetting'
import {
  getLocalCommandSourcePolicyNotice,
  getLocalHookFields
} from '@/components/settings/repository/hooks/repository-hook-settings-draft'
import { useRepositoryHookSettingsDraft } from '@/components/settings/repository/hooks/use-repository-hook-settings-draft'
import { getRepoExecutionHostId } from '../../../../../shared/execution-host/execution-host'
import type { Repo } from '../../../../../shared/repository/repo-types'
import type { RepoHookSettings } from '../../../../../shared/workspace-setup/murcott-yaml-hook-types'
import { resolveHookCommandSourcePolicy } from '../../../../../shared/workspace-setup/hooks/hook-command-source-policy'
import type { SetupConfig } from '../../../../../shared/workspace-setup/hooks/murcott-hook-setup-config'

/** Saves what is still being edited; false when that failed, null when there was nothing to save. */
export type ComposerProjectSettingsHandle = { save: () => Promise<boolean> | null }

const saveError = (): string =>
  translate('sessionHistory.settings.saveError', 'Could not save. Try again.')

/** The project's own shared paths and setup script, edited in place; there is no copy for one worktree. Key it by repo. */
export function ComposerProjectSettings({
  repo,
  setupConfig,
  setupChecked,
  handleRef
}: {
  repo: Repo
  setupConfig: SetupConfig | null
  /** Whether murcott.yaml has been read, so that `setupConfig` is final. */
  setupChecked: boolean
  handleRef?: React.Ref<ComposerProjectSettingsHandle>
}): React.JSX.Element {
  const t = useTranslate()
  const scriptId = useId()
  const hostId = getRepoExecutionHostId(repo)
  const inFlight = useRef(new Set<Promise<boolean>>())
  const failedScript = useRef<RepoHookSettings | null>(null)
  const mounted = useRef(false)
  const [scriptFailed, setScriptFailed] = useState(false)

  useEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
    }
  }, [])

  const update = useCallback(
    (repoId: string, updates: Partial<Repo>): Promise<boolean> => {
      const run = appStoreActions.updateRepo(repoId, updates, { hostId }).catch(() => false)
      inFlight.current.add(run)
      void run.then(() => inFlight.current.delete(run))
      return run
    },
    [hostId]
  )
  const saveScript = useCallback(
    (settings: RepoHookSettings): void => {
      failedScript.current = null
      void update(repo.id, { hookSettings: settings }).then((saved) => {
        failedScript.current = saved ? null : settings
        setScriptFailed(!saved)
        if (!saved && !mounted.current) {
          toast.error(saveError())
        }
      })
    },
    [repo.id, update]
  )
  const paths = useSharedPathsEditor(repo, update)
  const {
    hookSettingsDraft,
    updateScriptDraft,
    commitScriptDraft,
    flushScriptDraftOnUnmount,
    updateHookSettingsPolicyDraft
  } = useRepositoryHookSettingsDraft({
    repo,
    repoHostIdentity: `${hostId}:${repo.id}`,
    onUpdateHookSettings: saveScript
  })

  useImperativeHandle(
    handleRef,
    () => ({
      save: () => {
        commitScriptDraft()
        if (failedScript.current) {
          saveScript(failedScript.current)
        }
        return inFlight.current.size === 0
          ? null
          : Promise.all(inFlight.current).then((saved) => saved.every(Boolean))
      }
    }),
    [commitScriptDraft, saveScript]
  )

  const [setupField] = getLocalHookFields(t)
  const script = hookSettingsDraft.scripts.setup ?? ''
  const hasSharedScript = Boolean(
    setupConfig && setupConfig.source !== 'local' && setupConfig.kind !== 'default-tabs'
  )
  const notice = getLocalCommandSourcePolicyNotice(
    {
      hooksInspectionReady: setupChecked,
      currentPolicy: resolveHookCommandSourcePolicy(hookSettingsDraft.commandSourcePolicy, {
        hasLocalScript: Boolean(script.trim())
      }),
      setupScript: script,
      archiveScript: undefined,
      hasSharedScript
    },
    t
  )
  return (
    <div ref={flushScriptDraftOnUnmount} className="flex flex-col">
      <div className={PROPERTY_ROW_CLASS}>
        <span className={PROPERTY_KEY_CLASS}>
          {t('components.newWorkspace.projectSettings.sharedPaths', 'Shared paths')}
        </span>
        <div className="flex min-w-0 flex-wrap items-center gap-1.5">
          {paths.paths.length > 0 ? (
            <SharedPathChips editor={paths} />
          ) : (
            <span className="text-xs text-muted-foreground/75">
              {t('components.newWorkspace.projectSettings.noSharedPaths', 'None')}
            </span>
          )}
          <AddSharedPathButton editor={paths} compact />
          {paths.saveFailed ? <SaveFailed /> : null}
        </div>
      </div>
      <div className={PROPERTY_ROW_CLASS}>
        <label htmlFor={scriptId} className={cn(PROPERTY_KEY_CLASS, 'self-start pt-2')}>
          {setupField.label}
        </label>
        <div className="flex min-w-0 flex-col gap-1 py-1">
          <textarea
            id={scriptId}
            value={script}
            onChange={(event) => updateScriptDraft('setup', event.target.value)}
            onBlur={commitScriptDraft}
            placeholder={setupField.placeholder}
            spellCheck={false}
            rows={2}
            className="scrollbar-sleek max-h-40 w-full min-w-0 resize-none overflow-y-auto rounded-md border border-input bg-muted/20 px-2 py-1.5 font-mono text-[11.5px] leading-5 outline-none [field-sizing:content] placeholder:text-muted-foreground/75 focus-visible:border-ring focus-visible:ring-2 focus-visible:ring-ring/35"
          />
          {!script.trim() && hasSharedScript && !hookSettingsDraft.commandSourcePolicy ? (
            <p className="text-[11px] text-muted-foreground">
              {t(
                'components.newWorkspace.projectSettings.replacesShared',
                'murcott.yaml already has a setup script. One written here runs instead of it.'
              )}
            </p>
          ) : null}
          {scriptFailed ? <SaveFailed /> : null}
          {notice ? (
            <LocalCommandSourceNotice
              notice={notice}
              onSelectPolicy={(commandSourcePolicy) =>
                updateHookSettingsPolicyDraft({ commandSourcePolicy })
              }
            />
          ) : null}
        </div>
      </div>
      <p className="border-b border-border py-1.5 text-[11px] text-muted-foreground">
        {t(
          'components.newWorkspace.projectSettings.note',
          "These are the project's settings. Worktrees you create later use them too."
        )}
      </p>
    </div>
  )
}

function SaveFailed(): React.JSX.Element {
  const t = useTranslate()
  return (
    <p role="alert" className="text-xs text-destructive">
      {t('sessionHistory.settings.saveError', 'Could not save. Try again.')}
    </p>
  )
}
