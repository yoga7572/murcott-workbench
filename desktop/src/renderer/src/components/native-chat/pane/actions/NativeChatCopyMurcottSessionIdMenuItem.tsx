import { Copy } from 'lucide-react'
import { toast } from 'sonner'
import { DropdownMenuItem } from '@/components/ui/dropdown-menu'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { useTranslate } from '@/i18n/use-translate'

export type CopyMurcottIdMenuItemCopy = {
  label: string
  tooltip: string
  copied: string
  failed: string
}

// Module level: React Compiler can't lower try/catch/finally inside a component.
async function copyMurcottId(
  resolveMurcottSessionId: () => Promise<string | null>,
  copy: CopyMurcottIdMenuItemCopy,
  onSettled: (() => void) | undefined
): Promise<void> {
  try {
    const murcottSessionId = await resolveMurcottSessionId()
    if (murcottSessionId) {
      await window.api.ui.writeClipboardText(murcottSessionId)
      toast.success(copy.copied)
    } else {
      toast.error(copy.failed)
    }
  } catch {
    toast.error(copy.failed)
  } finally {
    onSettled?.()
  }
}

/** Copies an Murcott id the host resolves at click, `murcott_session_id:<id>`; null resolves as a failure. */
export function CopyMurcottIdMenuItem({
  resolveMurcottSessionId,
  copy,
  onSettled
}: {
  resolveMurcottSessionId: () => Promise<string | null>
  copy: CopyMurcottIdMenuItemCopy
  onSettled?: () => void
}): React.JSX.Element {
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <DropdownMenuItem
          onSelect={() => void copyMurcottId(resolveMurcottSessionId, copy, onSettled)}
        >
          <Copy />
          {copy.label}
        </DropdownMenuItem>
      </TooltipTrigger>
      <TooltipContent side="right" sideOffset={8} className="max-w-[220px]">
        {copy.tooltip}
      </TooltipContent>
    </Tooltip>
  )
}

/** Copies the chat's Murcott session ID from the host: `murcott_session_id:<root>`, which `/clear` keeps. */
export function NativeChatCopyMurcottSessionIdMenuItem({
  resolveMurcottSessionId
}: {
  resolveMurcottSessionId: () => Promise<string | null>
}): React.JSX.Element {
  const t = useTranslate()
  return (
    <CopyMurcottIdMenuItem
      resolveMurcottSessionId={resolveMurcottSessionId}
      copy={{
        label: t(
          'components.native-chat.contextMenu.copyMurcottSessionId',
          'Copy Murcott Session ID'
        ),
        tooltip: t(
          'components.native-chat.contextMenu.murcottSessionIdTooltip',
          "Murcott's ID for this chat, separate from the agent CLI's own session ID. Agents use it to refer to each other through Murcott."
        ),
        copied: t(
          'components.native-chat.contextMenu.murcottSessionIdCopied',
          'Murcott session ID copied'
        ),
        failed: t(
          'components.native-chat.contextMenu.murcottSessionIdCopyFailed',
          'Unable to copy Murcott session ID'
        )
      }}
    />
  )
}
