import { useState } from 'react'
import { ChevronRight, FolderOpen } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { ImeInput } from '@/lib/text-input/ime/ime-text-field'
import { useTranslate } from '@/i18n/use-translate'
import { appStoreActions } from '@/store/actions'
import { useAppStore } from '@/store/index'
import { isRuntimePathAbsolute } from '../../../../../../shared/file-access/cross-platform-path'

/** The picker is local to History. No directory is inspected while editing a path. */
export function CodexHistoryFolder(): React.JSX.Element {
  const t = useTranslate()
  const current = useAppStore((state) => state.settings?.aiVaultCodexHome ?? '')
  const [path, edit] = useState(current)
  const [busy, setBusy] = useState(false)
  const [failed, setFailed] = useState(false)
  const label = t('aiVault.codexSource.folder', 'Codex history folder')
  const apply = async (value: string): Promise<void> => {
    if (
      value &&
      ((!value.startsWith('~/') && !isRuntimePathAbsolute(value)) ||
        value.length > 4096 ||
        value.split(/[\\/]/).includes('..') ||
        Array.from(value).some((char) => char.charCodeAt(0) < 32))
    ) {
      setFailed(true)
      return
    }
    setBusy(true)
    setFailed(false)
    try {
      await appStoreActions.updateSettingsOrThrow({ aiVaultCodexHome: value }, (saved) => {
        if ((saved.aiVaultCodexHome ?? '') !== value) {
          throw new Error('History folder was not saved')
        }
      })
    } catch {
      setFailed(true)
    } finally {
      setBusy(false)
    }
  }
  return (
    <details className="group mt-1 text-[11px] text-muted-foreground">
      <summary className="flex cursor-pointer list-none items-center gap-1 py-0.5 hover:text-foreground">
        <ChevronRight className="size-3 shrink-0 group-open:rotate-90" />
        <FolderOpen className="size-3 shrink-0" />
        <span className="truncate">{label}</span>
        {current ? (
          <span className="ml-auto shrink-0">{t('aiVault.codexSource.custom', 'Custom')}</span>
        ) : null}
      </summary>
      <div className="mt-1 space-y-2 rounded-md border border-sidebar-border px-2 py-2">
        <p>
          {t(
            'aiVault.codexSource.help',
            'Choose the folder containing sessions. Reads JSONL and Zstandard files for registered projects only. Your Codex account stays unchanged.'
          )}
        </p>
        <ImeInput
          aria-label={label}
          aria-invalid={failed}
          className="h-7 w-full rounded-md border border-sidebar-border bg-input/50 px-2 font-mono text-xs text-foreground"
          placeholder="~/.codex"
          disabled={busy}
          spellCheck={false}
          value={path}
          onChange={(event) => {
            edit(event.target.value)
            setFailed(false)
          }}
        />
        <div className="flex flex-wrap items-center gap-1">
          <Button
            type="button"
            variant="outline"
            size="xs"
            disabled={busy}
            onClick={() => {
              edit('~/.codex-chatgpt')
              setFailed(false)
            }}
          >
            ChatGPT
          </Button>
          {current && (
            <Button
              type="button"
              variant="ghost"
              size="xs"
              disabled={busy}
              onClick={() => void apply('')}
            >
              {t('aiVault.codexSource.reset', 'Use default')}
            </Button>
          )}
          <Button
            type="button"
            size="xs"
            className="ml-auto"
            disabled={busy || !path.trim() || path.trim() === current}
            onClick={() => void apply(path.trim())}
          >
            {t('aiVault.codexSource.use', 'Use folder')}
          </Button>
        </div>
        {failed && (
          <p role="alert" className="text-destructive">
            {t(
              'aiVault.codexSource.error',
              'Could not save the folder. Enter an absolute path or start with ~/.'
            )}
          </p>
        )}
      </div>
    </details>
  )
}
