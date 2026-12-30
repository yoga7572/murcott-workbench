import { useState, type RefObject, type ReactNode } from 'react'
import { useTranslate } from '@/i18n/use-translate'
import { hasHostCopy } from '@/web/preload-api/preferences/host-copy'
import { isThisComputerHost } from '@/lib/files/os-open/this-computer-host'
import {
  LOCAL_EXECUTION_HOST_ID,
  type ExecutionHostId
} from '../../../../shared/execution-host/execution-host'
import type { Bot } from '../../../../shared/bot-types'
import { LocalBotRoleField } from './LocalBotRole'
import { NewBotFaceButton } from './BotFaceEditor'
import { BotRolePresets } from './BotRolePresets'
import { DEFAULT_FACE, type FaceChoice } from './bot-face'
import { freeBotName } from './sharing/new-bot-from-share'

type LocalProfile = {
  params: (FaceChoice & { roleSummary?: string }) | null
  presets: ReactNode
  button: ReactNode
  roleField: ReactNode
  dirty: boolean
  reset: () => void
}

export function useLocalBotProfile({
  hostId,
  agent,
  creating,
  custom,
  hostBots,
  setName,
  nameRef,
  clearError
}: {
  hostId: ExecutionHostId
  agent?: string
  creating: boolean
  custom: boolean
  hostBots: readonly Pick<Bot, 'name'>[]
  setName: (name: string) => void
  nameRef: RefObject<HTMLInputElement | null>
  clearError: () => void
}): LocalProfile {
  const t = useTranslate()
  const [roleSummary, setRoleSummary] = useState('')
  const [appearance, setAppearance] = useState<FaceChoice | null>(null)
  const local =
    custom && (isThisComputerHost(hostId) || (hostId === LOCAL_EXECUTION_HOST_ID && hasHostCopy()))
  const withRole = local && (!agent || agent === 'claude')
  const face = appearance ?? DEFAULT_FACE
  const role = roleSummary.trim()
  return {
    params: local ? { ...face, ...(withRole && role ? { roleSummary: role } : {}) } : null,
    presets: withRole ? (
      <BotRolePresets
        disabled={creating}
        onSelect={(preset) => {
          setName(freeBotName(preset.name, hostBots))
          setRoleSummary(preset.role)
          setAppearance({ avatar: preset.avatar, avatarColor: preset.avatarColor })
          clearError()
          nameRef.current?.focus()
          nameRef.current?.select()
        }}
      />
    ) : null,
    button: local ? (
      <NewBotFaceButton value={face} onChange={setAppearance} disabled={creating} />
    ) : undefined,
    roleField: withRole ? (
      <LocalBotRoleField value={roleSummary} onChange={setRoleSummary} disabled={creating} />
    ) : role ? (
      <p role="status" className="text-xs text-muted-foreground">
        {t('botFace.localRoleOnly', 'The role will only be saved for a local Claude Code bot.')}
      </p>
    ) : null,
    dirty: appearance !== null || role.length > 0,
    reset: () => {
      setRoleSummary('')
      setAppearance(null)
    }
  }
}
