import { useState } from 'react'
import { ImeTextarea } from '@/lib/text-input/ime/ime-text-field'
import { useTranslate } from '@/i18n/use-translate'
import { Button } from '@/components/ui/button'
import type { Bot } from '../../../../shared/bot-types'
import type { BotUpdateParams } from '../../../../shared/rpc-contract/bots-params'
import { BotFaceSettings } from './BotFaceEditor'

type FieldProps = { value: string; onChange: (value: string) => void; disabled?: boolean }

export function LocalBotRoleField({ value, onChange, disabled }: FieldProps): React.JSX.Element {
  const t = useTranslate()
  return (
    <label className="flex min-w-0 flex-col gap-1.5 text-xs font-medium">
      {t('botRole.label', 'Role (optional)')}
      <ImeTextarea
        rows={2}
        className="w-full resize-y rounded-md border border-border bg-background px-2.5 py-2 text-sm font-normal scrollbar-sleek"
        value={value}
        maxLength={600}
        disabled={disabled}
        placeholder={t('botRole.placeholder', 'For example, review changes and flag missing tests')}
        onChange={(event) =>
          onChange(event.currentTarget.value.replace(/[\r\n\u2028\u2029]+/gu, ' '))
        }
      />
      <span className="text-xs font-normal text-muted-foreground">
        {t(
          'botRole.file',
          'Saved to this bot’s CLAUDE.md. Changes apply at the next CLI start in private chats and on the next message in group chats.'
        )}
      </span>
    </label>
  )
}

export function LocalBotRoleSettings({
  bot,
  update,
  disabled
}: {
  bot: Bot
  update: (change: { roleSummary: string }) => Promise<Bot | null>
  disabled: boolean
}): React.JSX.Element {
  const t = useTranslate()
  const [draft, edit] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState(false)
  const value = draft ?? bot.roleSummary ?? ''
  const save = async (): Promise<void> => {
    if (busy) {
      return
    }
    setBusy(true)
    setError(false)
    try {
      const saved = await update({ roleSummary: value.trim() })
      if (!saved || saved.roleSummary !== value.trim()) {
        setError(true)
      } else {
        edit(null)
      }
    } catch {
      setError(true)
    } finally {
      setBusy(false)
    }
  }
  return (
    <div className="space-y-2 rounded-[10px] border border-border/60 p-3">
      <LocalBotRoleField
        value={value}
        disabled={disabled || busy}
        onChange={(line) => {
          edit(line)
          setError(false)
        }}
      />
      {error ? (
        <p role="alert" className="text-xs text-destructive">
          {t(
            'botRole.conflict',
            'Role not saved. Check the bot folder and any edits to CLAUDE.md.'
          )}
        </p>
      ) : null}
      {draft !== null && draft.trim() !== (bot.roleSummary ?? '') ? (
        <div className="flex justify-end gap-2">
          <Button
            size="sm"
            variant="ghost"
            disabled={disabled || busy}
            onClick={() => {
              edit(null)
              setError(false)
            }}
          >
            {t('botRole.cancel', 'Cancel')}
          </Button>
          <Button size="sm" disabled={disabled || busy} onClick={() => void save()}>
            {t('botRole.save', 'Save role')}
          </Button>
        </div>
      ) : null}
    </div>
  )
}

export function LocalBotProfileSettings({
  bot,
  update,
  disabled
}: {
  bot: Bot
  update: (updates: BotUpdateParams['updates']) => Promise<Bot | null>
  disabled: boolean
}): React.JSX.Element {
  return (
    <>
      <div className="rounded-[10px] border border-border/60 p-3">
        <BotFaceSettings bot={bot} update={update} disabled={disabled} />
      </div>
      {bot.agent === 'claude' ? (
        <LocalBotRoleSettings bot={bot} update={update} disabled={disabled} />
      ) : null}
    </>
  )
}
