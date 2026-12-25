// @vitest-environment happy-dom
import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, expect, it } from 'vitest'
import { TooltipProvider } from '@/components/ui/tooltip'
import { createStructuredAgentSessionOptionRecord } from '../../../../../../../shared/agent-session/options/reconciliation/structured-agent-session-option-state'
import { structuredAgentSessionPermissionDescriptor } from '../../../../../../../shared/agent-session/options/permissions/structured-agent-session-permission-option'
import type { SessionOptionsSurface } from '../../../../../../../shared/native-chat/input/native-chat-session-options'
import { NativeChatComposerPermissionPicker } from './NativeChatPermissionModePicker'
import { NATIVE_CHAT_PERMISSION_MODE_ICONS } from './native-chat-permission-mode-labels'

afterEach(cleanup)

const surface: SessionOptionsSurface = {
  getSnapshot: () => [],
  setOption: async () => ({ snapshot: [] }),
  invokeAction: async () => ({ snapshot: [] }),
  subscribe: () => () => {}
}

type State = Omit<Parameters<typeof structuredAgentSessionPermissionDescriptor>[0], 'record'>

/** The pill as the composer draws it from what the host says of the chat. */
function pill(state: State): HTMLElement {
  cleanup()
  const descriptor = structuredAgentSessionPermissionDescriptor({
    record: createStructuredAgentSessionOptionRecord('claude'),
    permissionOwnSupported: true,
    ...state
  })
  render(
    <NativeChatComposerPermissionPicker
      surface={surface}
      snapshot={descriptor ? [descriptor] : []}
      agent="claude"
    />,
    { wrapper: TooltipProvider }
  )
  return screen.getByRole('button')
}
function drawn(mode: keyof typeof NATIVE_CHAT_PERMISSION_MODE_ICONS): string {
  const Icon = NATIVE_CHAT_PERMISSION_MODE_ICONS[mode]
  const { container, unmount } = render(<Icon className="size-3.5 shrink-0" aria-hidden />)
  const svg = container.innerHTML
  unmount()
  return svg
}

it('says beside the icon what comes after the turn, and keeps the icon of what is in force', () => {
  const waiting = pill({
    permissionMode: 'full-access',
    runningPermissionMode: 'ask',
    permissionModeWaits: true
  })
  expect(waiting.textContent).toBe('After this turn: Full access')
  expect(waiting.getAttribute('aria-label')).toContain('currently using Ask for approval')
  const html = waiting.innerHTML
  expect(html).toContain(drawn('ask'))
})

it('says that it waits for background work once the turn itself is over', () => {
  const waiting = pill({
    permissionMode: 'full-access',
    runningPermissionMode: 'ask',
    permissionModeWaits: true,
    permissionModeWaitsBehind: true
  })
  expect(waiting.textContent).toBe('After the background work: Full access')
  expect(waiting.getAttribute('aria-label')).toContain('currently using Ask for approval')
})

it('names the person’s own settings when those are what comes next', () => {
  const waiting = pill({
    permissionMode: 'own',
    runningPermissionMode: 'accept-edits',
    reportedPermissionMode: 'accept-edits',
    permissionModeWaits: true
  })
  expect(waiting.textContent).toMatch(/^After this turn: .*settings$/)
})

it('is the plain icon of the new mode once the agent was started in it', () => {
  const done = pill({ permissionMode: 'full-access', runningPermissionMode: 'full-access' })
  expect(done.textContent).toBe('')
  const html = done.innerHTML
  expect(html).toContain(drawn('full-access'))
})
