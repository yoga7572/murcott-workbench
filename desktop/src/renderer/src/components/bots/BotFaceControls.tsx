import { Button } from '@/components/ui/button'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { cn } from '@/lib/class-names'
import { parseBotAvatar } from '../../../../shared/bot-avatar'
import type { Bot } from '../../../../shared/bot-types'
import { wornBotOutfit } from '../../../../shared/bots/bot-avatar-outfit'
import { BotAvatarTileFrame } from './BotAvatarTileFrame'
import { DressedBotMascotTile } from './BotMascotBitmapTile'
import { DEFAULT_FACE, faceImage } from './bot-face'

type Look = Pick<Bot, 'avatar' | 'avatarColor' | 'avatarOutfit'>

export function FaceTile({
  look,
  className
}: {
  look: Look
  className: string
}): React.JSX.Element {
  const parsed = parseBotAvatar(look.avatar)
  if (parsed?.kind === 'mascot') {
    return (
      <DressedBotMascotTile
        id={parsed.id}
        color={look.avatarColor}
        outfit={wornBotOutfit(look.avatarOutfit)}
        className={className}
      />
    )
  }
  const emoji = parsed?.kind === 'emoji' ? parsed.emoji : null
  return (
    <BotAvatarTileFrame
      src={emoji !== null ? null : faceImage(look.avatar ?? DEFAULT_FACE.avatar, look.avatarColor)}
      fallback={emoji}
      className={cn(emoji && 'rounded-full', className)}
    />
  )
}

export function FaceOption({
  label,
  onClick,
  selected,
  children,
  color = false
}: {
  label: string
  selected: boolean
  onClick: () => void
  children: React.ReactNode
  color?: boolean
}): React.JSX.Element {
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <Button
          type="button"
          size="icon-sm"
          variant={color ? 'ghost' : 'outline'}
          aria-label={label}
          aria-pressed={selected}
          className={cn(
            'size-8 p-0',
            color ? 'size-7 rounded-full' : 'bg-muted/60',
            selected && 'border-foreground/70 ring-1 ring-foreground/70 ring-inset'
          )}
          onClick={onClick}
        >
          {children}
        </Button>
      </TooltipTrigger>
      <TooltipContent side="top" sideOffset={4}>
        {label}
      </TooltipContent>
    </Tooltip>
  )
}

export function Options({
  title,
  children
}: {
  title: string
  children: React.ReactNode
}): React.JSX.Element {
  return (
    <fieldset className="min-w-0">
      <legend className="mb-1 text-xs font-medium text-muted-foreground">{title}</legend>
      <div className="flex flex-wrap gap-1">{children}</div>
    </fieldset>
  )
}
