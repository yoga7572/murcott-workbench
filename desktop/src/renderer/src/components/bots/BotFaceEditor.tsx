import { useState } from 'react'
import { Pencil, Shuffle } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { useTranslate } from '@/i18n/use-translate'
import { ImeInput } from '@/lib/text-input/ime/ime-text-field'
import {
  PICKABLE_BOT_MASCOT_IDS,
  mascotAvatar,
  parseBotAvatar
} from '../../../../shared/bot-avatar'
import type { Bot } from '../../../../shared/bot-types'
import { wornBotOutfit } from '../../../../shared/bots/bot-avatar-outfit'
import { FaceTile, FaceOption, Options } from './BotFaceControls'
import { DressedBotMascotTile } from './BotMascotBitmapTile'
import {
  DEFAULT_FACE,
  FACE_COLORS,
  FACE_EXPRESSIONS,
  FACE_SHAPES,
  faceImage,
  faceToken,
  randomFace,
  readFace,
  type FaceChoice
} from './bot-face'

const EMOJI = [
  '🤖',
  '🤓',
  '👩🏽‍💻',
  '🧑‍🎨',
  '🧑‍🔬',
  '🧑‍🚀',
  '🐱',
  '🐶',
  '🦊',
  '🐼',
  '🦉',
  '🐙',
  '🍊',
  '🌱',
  '✨',
  '🎨',
  '🔍',
  '🛠️',
  '🧭',
  '📐'
]
const graphemes = new Intl.Segmenter(undefined, { granularity: 'grapheme' })

type Look = Pick<Bot, 'avatar' | 'avatarColor' | 'avatarOutfit'>
type FaceMode = 'face' | 'emoji' | 'mascot'

type Props = {
  value: Look
  save: (next: FaceChoice) => Promise<boolean>
  disabled?: boolean
  close?: () => void
  creating?: boolean
}

export function BotFaceEditor({
  value,
  save,
  disabled,
  close,
  creating
}: Props): React.JSX.Element {
  const t = useTranslate()
  const [draft, setDraft] = useState<(FaceChoice & { typing?: boolean }) | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState(false)
  const [lastFace, keepFace] = useState(DEFAULT_FACE.avatar)
  const [lastEmoji, keepEmoji] = useState(EMOJI[0])
  const [lastMascot, keepMascot] = useState(mascotAvatar(PICKABLE_BOT_MASCOT_IDS[0]))
  const avatar = draft?.avatar ?? value.avatar ?? DEFAULT_FACE.avatar
  const avatarColor = draft?.avatarColor ?? value.avatarColor ?? DEFAULT_FACE.avatarColor
  const parsed = parseBotAvatar(avatar)
  const mode: FaceMode = draft?.typing
    ? 'emoji'
    : parsed?.kind === 'mascot'
      ? 'mascot'
      : parsed?.kind === 'face'
        ? 'face'
        : 'emoji'
  const { shape, expression } = readFace(avatar)
  const dirty =
    draft !== null && (draft.avatar !== value.avatar || draft.avatarColor !== value.avatarColor)
  const valid =
    mode !== 'emoji' ||
    (avatar.trim().length > 0 &&
      avatar.length <= 64 &&
      !/[\p{Cc}\p{Cs}\u2028\u2029]/u.test(avatar) &&
      Array.from(graphemes.segment(avatar)).length === 1)
  const choose = (next: string, color = avatarColor, typing = false): void => {
    setDraft({ avatar: next, avatarColor: color, typing })
    setError(false)
  }
  const modes = {
    face: t('botFace.geometry', 'Geometry'),
    emoji: t('botFace.emoji', 'Emoji'),
    mascot: t('botFace.mascots', 'Mascots')
  }
  const switchTo = (target: FaceMode): void => {
    if (mode === target) {
      return
    }
    if (mode === 'face') {
      keepFace(avatar)
    }
    if (mode === 'emoji' && valid) {
      keepEmoji(avatar)
    }
    if (mode === 'mascot') {
      keepMascot(avatar)
    }
    choose({ face: lastFace, emoji: lastEmoji, mascot: lastMascot }[target])
  }
  const cancel = (): void => {
    setDraft(null)
    setError(false)
    close?.()
  }
  const submit = async (): Promise<void> => {
    if (!valid || busy || disabled) {
      return
    }
    if (!dirty) {
      close?.()
      return
    }
    setBusy(true)
    setError(false)
    try {
      if (await save({ avatar, avatarColor })) {
        cancel()
      } else {
        setError(true)
      }
    } catch {
      setError(true)
    } finally {
      setBusy(false)
    }
  }
  return (
    <fieldset
      aria-busy={busy}
      disabled={disabled || busy}
      className="@container/bot-face min-w-0 space-y-2.5"
      data-bot-face-editor=""
    >
      <div className="grid grid-cols-[auto_minmax(0,1fr)_auto] items-center gap-x-2 gap-y-1">
        <FaceTile
          look={{
            avatar: valid ? avatar : EMOJI[0],
            avatarColor,
            avatarOutfit: value.avatarOutfit
          }}
          className="size-9 rounded-lg border border-border bg-muted/60 text-xl @min-[22rem]/bot-face:row-span-2 @min-[22rem]/bot-face:size-12 @min-[22rem]/bot-face:text-2xl"
        />
        <span className="text-xs font-medium">{t('botFace.avatar', 'Avatar')}</span>
        <div className="col-span-3 row-start-2 flex flex-wrap items-center gap-1 @min-[22rem]/bot-face:col-span-1 @min-[22rem]/bot-face:col-start-2">
          {(['face', 'emoji', 'mascot'] as const).map((key) => (
            <Button
              key={key}
              size="xs"
              type="button"
              variant="secondary"
              aria-pressed={mode === key}
              className="px-2 aria-pressed:bg-foreground aria-pressed:text-background"
              onClick={() => switchTo(key)}
            >
              {modes[key]}
            </Button>
          ))}
        </div>
        <Button
          type="button"
          variant="ghost"
          size="xs"
          className="col-start-3 row-start-1 gap-1 @min-[22rem]/bot-face:row-span-2"
          onClick={() => {
            const next = randomFace({ avatar, avatarColor })
            if (mode === 'emoji' && valid) {
              keepEmoji(avatar)
            }
            if (mode === 'mascot') {
              keepMascot(avatar)
            }
            choose(next.avatar, next.avatarColor)
          }}
        >
          <Shuffle className="size-3.5" />
          {t('botFace.randomize', 'Randomize')}
        </Button>
      </div>
      {mode === 'face' ? (
        <>
          <Options title={t('botFace.shape', 'Shape')}>
            {FACE_SHAPES.map((item) => (
              <FaceOption
                key={item.id}
                label={t(`botFace.shapes.${item.id}`, item.title)}
                selected={shape === item}
                onClick={() => choose(faceToken(item, expression))}
              >
                <img
                  src={faceImage(faceToken(item, expression), avatarColor)}
                  className="size-6"
                  alt=""
                  draggable={false}
                />
              </FaceOption>
            ))}
          </Options>
          <Options title={t('botFace.expression', 'Expression')}>
            {FACE_EXPRESSIONS.map((item) => (
              <FaceOption
                key={item.id}
                label={t(`botFace.expressions.${item.id}`, item.title)}
                selected={expression === item}
                onClick={() => choose(faceToken(shape, item))}
              >
                <img
                  src={faceImage(faceToken(shape, item), avatarColor)}
                  className="size-6"
                  alt=""
                  draggable={false}
                />
              </FaceOption>
            ))}
          </Options>
        </>
      ) : mode === 'emoji' ? (
        <>
          <Options title={modes.emoji}>
            {EMOJI.map((symbol) => (
              <FaceOption
                key={symbol}
                label={symbol}
                selected={avatar === symbol}
                onClick={() => choose(symbol)}
              >
                <span className="text-base">{symbol}</span>
              </FaceOption>
            ))}
          </Options>
          <ImeInput
            value={avatar}
            aria-label={t('botFace.custom', 'Custom emoji or symbol')}
            className="h-8 w-full rounded-md border border-border bg-background px-2.5 text-sm"
            aria-invalid={!valid}
            onFocus={(event) => event.currentTarget.select()}
            onKeyDown={(event) => {
              if (event.key === 'Enter' && !event.nativeEvent.isComposing) {
                event.preventDefault()
                event.stopPropagation()
                void submit()
              }
            }}
            onChange={(event) => choose(event.currentTarget.value.trim(), avatarColor, true)}
          />
          {valid ? null : (
            <p role="alert" className="text-xs text-destructive">
              {t('botFace.single', 'Enter one emoji or symbol.')}
            </p>
          )}
        </>
      ) : (
        <Options title={modes.mascot}>
          {PICKABLE_BOT_MASCOT_IDS.map((id, index) => (
            <FaceOption
              key={id}
              label={t('botFace.mascotNumber', 'Mascot {{number}}', { number: index + 1 })}
              selected={avatar === mascotAvatar(id)}
              onClick={() => choose(mascotAvatar(id))}
            >
              <DressedBotMascotTile
                id={id}
                color={avatarColor}
                outfit={wornBotOutfit(value.avatarOutfit)}
                className="size-7 rounded-md"
              />
            </FaceOption>
          ))}
        </Options>
      )}
      {mode === 'emoji' ? null : (
        <Options title={t('botFace.color', 'Color')}>
          {FACE_COLORS.map(({ id, hex }) => (
            <FaceOption
              key={id}
              color
              label={t(`botFace.colors.${id}`, id)}
              selected={avatarColor === hex}
              onClick={() => choose(avatar, hex)}
            >
              <span
                className="size-5 rounded-full border border-border"
                style={{ backgroundColor: hex }}
              />
            </FaceOption>
          ))}
        </Options>
      )}
      {error ? (
        <p role="alert" className="text-xs text-destructive">
          {t('botFace.error', 'Could not save this avatar. Try again.')}
        </p>
      ) : null}
      {close || dirty || busy || error ? (
        <div className="flex justify-end gap-2">
          <Button type="button" size="sm" variant="ghost" onClick={cancel}>
            {t('botRole.cancel', 'Cancel')}
          </Button>
          <Button type="button" size="sm" disabled={!valid} onClick={() => void submit()}>
            {creating ? t('botFace.apply', 'Apply') : t('botFace.save', 'Save avatar')}
          </Button>
        </div>
      ) : null}
    </fieldset>
  )
}

export function NewBotFaceButton({
  value,
  onChange,
  disabled
}: {
  value: FaceChoice
  onChange: (next: FaceChoice) => void
  disabled: boolean
}): React.JSX.Element {
  const [open, setOpen] = useState(false)
  const t = useTranslate()
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <Button
          type="button"
          variant="outline"
          size="icon"
          className="relative size-16 rounded-xl bg-muted/60 p-1"
          disabled={disabled}
          aria-label={t('bots.new.changePicture', 'Change picture')}
        >
          <FaceTile look={value} className="size-full rounded-lg text-2xl" />
          <span
            aria-hidden
            className="absolute -right-1.5 -bottom-1.5 flex size-5 items-center justify-center rounded-full border border-border bg-popover text-muted-foreground"
          >
            <Pencil className="size-3" />
          </span>
        </Button>
      </PopoverTrigger>
      <PopoverContent
        wheelScroll
        align="start"
        collisionPadding={16}
        className="w-[min(29rem,var(--radix-popover-content-available-width))] overflow-y-auto p-3 scrollbar-sleek"
      >
        <BotFaceEditor
          value={value}
          creating
          close={() => setOpen(false)}
          save={async (next) => {
            onChange(next)
            return true
          }}
        />
      </PopoverContent>
    </Popover>
  )
}

export function BotFaceSettings({
  bot,
  update,
  disabled,
  close
}: {
  bot: Bot
  update: (next: FaceChoice) => Promise<Bot | null>
  disabled?: boolean
  close?: () => void
}): React.JSX.Element {
  return (
    <BotFaceEditor
      key={bot.id}
      value={bot}
      disabled={disabled}
      close={close}
      save={async (next) => {
        const saved = await update(next)
        return saved?.avatar === next.avatar && saved.avatarColor === next.avatarColor
      }}
    />
  )
}
