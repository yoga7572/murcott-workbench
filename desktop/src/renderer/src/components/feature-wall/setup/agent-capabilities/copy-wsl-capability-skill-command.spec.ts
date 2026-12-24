import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { CLIPBOARD_TEXT_WRITE_TOO_LARGE_ERROR } from '../../../../../../shared/clipboard/clipboard-text'

const { toastSuccess, toastError } = vi.hoisted(() => ({
  toastSuccess: vi.fn(),
  toastError: vi.fn()
}))

vi.mock('sonner', () => ({ toast: { success: toastSuccess, error: toastError } }))

import type { LocalAgentRuntime } from '../../../../lib/skills/runtime/skill-runtime-command'
import { copyWslCapabilitySkillCommand } from './copy-wsl-capability-skill-command'

const wslRuntime: LocalAgentRuntime = { runtime: 'wsl', wslDistro: 'Ubuntu', label: 'Ubuntu' }

describe('copyWslCapabilitySkillCommand', () => {
  const writeClipboardText = vi.fn<(text: string) => Promise<void>>()

  beforeEach(() => {
    vi.stubGlobal('window', { api: { ui: { writeClipboardText } } })
  })

  afterEach(() => {
    vi.unstubAllGlobals()
    vi.clearAllMocks()
  })

  it('returns the command once the clipboard write resolves', async () => {
    writeClipboardText.mockResolvedValue()

    const command = await copyWslCapabilitySkillCommand(['murcott-cli'], wslRuntime)

    expect(command).toEqual(expect.stringContaining('murcott-cli'))
    expect(writeClipboardText).toHaveBeenCalledTimes(1)
    expect(toastError).not.toHaveBeenCalled()
  })

  it('handles a rejected write with a too-large failure toast and returns null', async () => {
    writeClipboardText.mockRejectedValue(
      new Error(
        `Error invoking remote method 'clipboard:writeText': Error: ${CLIPBOARD_TEXT_WRITE_TOO_LARGE_ERROR}`
      )
    )

    await expect(copyWslCapabilitySkillCommand(['murcott-cli'], wslRuntime)).resolves.toBeNull()

    expect(toastError).toHaveBeenCalledWith("Couldn't copy", {
      description: 'The text is too large to copy.'
    })
    expect(toastSuccess).not.toHaveBeenCalled()
  })

  it('shows the failure toast without a description for an unknown failure', async () => {
    writeClipboardText.mockRejectedValue(new Error('native clipboard unavailable'))

    await expect(copyWslCapabilitySkillCommand(['murcott-cli'], wslRuntime)).resolves.toBeNull()

    expect(toastError).toHaveBeenCalledWith("Couldn't copy", { description: undefined })
  })
})
