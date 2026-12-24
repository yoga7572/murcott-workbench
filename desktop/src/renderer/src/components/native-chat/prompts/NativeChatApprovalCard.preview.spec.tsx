// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it } from 'vitest'
import { TooltipProvider } from '@/components/ui/tooltip'
import type { AgentJournalApprovalItem } from '../../../../../shared/agent-session/journal/agent-session-journal-types'
import { chatApprovalFromJournal } from '../../../../../shared/native-chat/input/native-chat-interactive-prompt'
import { NativeChatApprovalCard } from './NativeChatApprovalCard'

afterEach(cleanup)

const EDIT: AgentJournalApprovalItem = {
  kind: 'approval',
  title: 'Allow Edit?',
  toolName: 'Edit',
  detail: '/w/note.txt\n原本：\n  一\n  二\n  三\n改成：改過',
  preview: ['note.txt（在 /w）', '原本：一 ↵ 二 ↵ 三', '改成：改過'],
  options: [{ id: 'allow', label: 'Allow', intent: 'allow_once' }],
  resolution: { state: 'pending', resolvedBy: null, selectedOptionId: null, resolvedAt: null }
}
const show = (body: AgentJournalApprovalItem): HTMLElement => {
  cleanup()
  render(
    <NativeChatApprovalCard
      approval={chatApprovalFromJournal(body)}
      onChoose={() => {}}
      shouldFocus={false}
    />,
    { wrapper: TooltipProvider }
  )
  return document.querySelector<HTMLElement>('[data-native-chat-approval-detail]')!
}

it('shows the file, the text and what it becomes on the folded card, none of it clipped', () => {
  const detail = show(EDIT)
  expect(detail.textContent).toBe(EDIT.preview?.join('\n'))
  expect(detail.className).not.toContain('line-clamp')
  fireEvent.click(screen.getByRole('button', { name: /Details/ }))
  expect(detail.textContent).toBe(EDIT.detail)
})

it('leaves a card without those lines as it was', () => {
  const { preview: _preview, ...bash } = EDIT
  const detail = show({ ...bash, toolName: 'Bash', detail: 'touch a' })
  expect(detail.textContent).toBe('touch a')
  expect(detail.className).toContain('line-clamp-3')
  expect(screen.queryByRole('button', { name: /Details/ })).toBeNull()
})
