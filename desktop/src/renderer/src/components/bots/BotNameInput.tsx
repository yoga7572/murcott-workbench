import type { RefObject } from 'react'
import { ImeInput } from '@/lib/text-input/ime/ime-text-field'
import { cn } from '@/lib/class-names'
import { useTranslate } from '@/i18n/use-translate'
import { BOT_NAME_MAX_LENGTH, type Bot } from '../../../../shared/bot-types'
import type { useBotNameError } from './use-bot-name-error'
import { BotNameSuggestion } from './NewBotDialogFooter'
import { BARE_HEADING_CLASS } from './new-bot-bare-fields'
import { freeBotName } from './sharing/new-bot-from-share'

export function BotNameInput({
  nameRef,
  nameField,
  name,
  setName,
  hostBots
}: {
  nameRef: RefObject<HTMLInputElement | null>
  nameField: ReturnType<typeof useBotNameError>
  name: string
  setName: (value: string) => void
  hostBots: readonly Bot[]
}): React.JSX.Element {
  const t = useTranslate()
  const trimmedName = name.trim()
  return (
    <>
      <ImeInput
        ref={nameRef}
        data-bot-dialog-name=""
        className={cn(
          BARE_HEADING_CLASS,
          'aria-invalid:px-2 aria-invalid:ring-1 aria-invalid:ring-destructive aria-invalid:outline-destructive'
        )}
        aria-label={t('bots.new.name', 'Name')}
        {...nameField.props}
        autoComplete="off"
        spellCheck={false}
        value={name}
        maxLength={BOT_NAME_MAX_LENGTH}
        placeholder={t('bots.new.name', 'Name')}
        onChange={(event) => setName(event.target.value)}
      />
      {nameField.hint}
      {nameField.taken ? (
        <BotNameSuggestion
          name={freeBotName(trimmedName, [{ name: trimmedName }, ...hostBots])}
          onUse={setName}
        />
      ) : null}
    </>
  )
}
