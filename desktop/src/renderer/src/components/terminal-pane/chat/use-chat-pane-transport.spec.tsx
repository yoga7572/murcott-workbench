// @vitest-environment happy-dom
import { act, cleanup, render, waitFor } from '@testing-library/react'
import { afterEach, expect, it } from 'vitest'
import { useChatPaneTransport } from './use-chat-pane-transport'
import { notifyPaneTransport } from '../pty-connection/lifecycle/pane-transport-changes'

afterEach(cleanup)
const makePane = (id: number) => ({ id, container: document.createElement('div') })
const signal = (pane: ReturnType<typeof makePane>) => act(() => notifyPaneTransport(pane.container))

function openChat(active: ReturnType<typeof makePane> | null) {
  const current = new Map<number, { getPtyId: () => string | null }>()
  const transports = { current }
  function Chat({ pane }: { pane: typeof active }) {
    return <div>{useChatPaneTransport(pane, transports) ?? 'offline'}</div>
  }
  const view = render(<Chat pane={active} />)
  return {
    current,
    read: () => view.container.textContent,
    select: (pane: typeof active) => view.rerender(<Chat pane={pane} />)
  }
}

it('receives a live connection after the saved layout has already set the same ID', async () => {
  const pane = makePane(1)
  pane.container.dataset.ptyId = 'saved'
  const chat = openChat(pane)
  expect(chat.read()).toBe('offline')
  chat.current.set(pane.id, { getPtyId: () => 'saved' })
  signal(pane)
  await waitFor(() => expect(chat.read()).toBe('saved'))
  chat.current.set(pane.id, { getPtyId: () => 'replacement' })
  signal(pane)
  await waitFor(() => expect(chat.read()).toBe('replacement'))
  chat.current.delete(pane.id)
  signal(pane)
  await waitFor(() => expect(chat.read()).toBe('offline'))
})

it('reopens in chat before the transport attaches, then releases it on exit', async () => {
  const pane = makePane(1)
  const chat = openChat(pane)
  expect(chat.read()).toBe('offline')
  chat.current.set(1, { getPtyId: () => 'live' })
  pane.container.dataset.ptyId = 'live'
  signal(pane)
  await waitFor(() => expect(chat.read()).toBe('live'))
  chat.current.delete(1)
  delete pane.container.dataset.ptyId
  signal(pane)
  await waitFor(() => expect(chat.read()).toBe('offline'))
})

it('only uses the selected transport, never a DOM value or a split sibling', async () => {
  const a = makePane(1)
  const b = makePane(2)
  const chat = openChat(null)
  chat.current.set(1, { getPtyId: () => 'first' })
  b.container.dataset.ptyId = 'untrusted'
  chat.select(b)
  expect(chat.read()).toBe('offline')
  chat.current.set(2, { getPtyId: () => 'second' })
  b.container.dataset.ptyId = 'not-an-id'
  signal(b)
  await waitFor(() => expect(chat.read()).toBe('second'))
  chat.select(a)
  chat.current.delete(2)
  delete b.container.dataset.ptyId
  signal(b)
  expect(chat.read()).toBe('first')
  chat.select(null)
  expect(chat.read()).toBe('offline')
})
