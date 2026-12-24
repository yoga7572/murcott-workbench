// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, expect, it } from 'vitest'
import {
  recordLocalResponse,
  resetLocalResponseSourcesForTests
} from '@/web/runtime/client/local-response-sources'
import { DemoDataStatusSegment } from './DemoDataStatusSegment'

function answered(method: string, source?: string): void {
  const _meta = { runtimeId: 'r', ...(source ? { source } : {}) }
  act(() => recordLocalResponse(method, { id: '1', ok: true, result: null, _meta }))
}

afterEach(() => {
  cleanup()
  resetLocalResponseSourcesForTests()
})

it('shows nothing while no source is known, or every answer is real', () => {
  const { container } = render(<DemoDataStatusSegment />)
  answered('repo.list')
  answered('repo.list', 'real')
  expect(container.innerHTML).toBe('')
})

it('appears on the first answer that is not real, and stays after real ones', () => {
  render(<DemoDataStatusSegment />)
  answered('repo.list', 'default')
  answered('repo.list', 'real')
  expect(screen.getByRole('button', { name: 'Demo data' })).toBeTruthy()
})

it('lists methods with their counts under each source, and keeps up while open', () => {
  render(<DemoDataStatusSegment />)
  answered('repo.list', 'demo')
  answered('repo.list', 'demo')
  answered('repo.list', 'real')
  answered('bots.list', 'tape')
  fireEvent.click(screen.getByRole('button', { name: 'Demo data' }))
  const rows = (name: string): (string | null)[] =>
    within(screen.getByRole('region', { name }))
      .getAllByRole('listitem')
      .map((row) => row.textContent)
  expect(rows('Demo')).toEqual(['repo.list2'])
  expect(rows('Tape')).toEqual(['bots.list1'])
  expect(rows('Real')).toEqual(['repo.list1'])
  expect(screen.queryByRole('region', { name: 'Default' })).toBeNull()
  answered('bots.list', 'tape')
  expect(rows('Tape')).toEqual(['bots.list2'])
})
