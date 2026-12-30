// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { ReplyResults, ViewReply } from './ReplyResults'

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

it('saves only the reply chosen in this room and requires a fresh board and card for the next reply', async () => {
  const a = { id: 'a', name: 'First board' }
  const b = { id: 'b', name: 'Second board' }
  const card = { id: 'work', title: 'Review', updatedAt: 'original' }
  const board = vi.fn(async (q: { action: string; board?: string; text?: string }) => ({
    boards: [a, b],
    board: q.board === 'b' ? b : a,
    cards:
      q.board === 'b'
        ? [
            {
              ...card,
              results:
                q.action === 'saveResult' ? [{ text: q.text, savedAt: '2026-12-30T00:00:00Z' }] : []
            }
          ]
        : [],
    online: false,
    projects: []
  }))
  vi.stubGlobal('murcottWindow', { board })
  const text = '# Result\n\n|A|B|\n|---|---|\n|1|2|\n\n![Private](https://example.invalid/image)'
  const view = (scope: string) => (
    <ReplyResults scope={scope}>
      <ViewReply text={text} />
      <ViewReply text="Other reply" />
    </ReplyResults>
  )
  const { container, rerender } = render(view('first'))
  const show = (i: number) => fireEvent.click(container.querySelectorAll('[data-open-reply]')[i]!)
  show(0)
  await screen.findByRole('table', {}, { timeout: 8000 })
  expect(container.querySelector('article img')).toBeNull()
  expect(board.mock.calls.every(([q]) => q.action === 'list')).toBe(true)
  const button = () => container.querySelector('[data-save-result]') as HTMLButtonElement
  expect(button().disabled).toBe(true)
  await screen.findByText('Second board')
  fireEvent.change(container.querySelector('[data-result-board]')!, { target: { value: 'b' } })
  await screen.findByText('Review')
  fireEvent.change(container.querySelector('[data-result-card]')!, { target: { value: 'work' } })
  fireEvent.click(button())
  await waitFor(() => expect(container.querySelector('[data-history]')).not.toBeNull())
  expect(board.mock.calls.filter(([q]) => q.action !== 'list')).toEqual([
    [{ action: 'saveResult', board: 'b', card: 'work', at: 'original', text }]
  ])
  show(1)
  await screen.findByText('Other reply')
  expect(button().disabled).toBe(true)
  rerender(view('second'))
  expect(container.querySelector('[data-results-panel]')).toBeNull()
})
