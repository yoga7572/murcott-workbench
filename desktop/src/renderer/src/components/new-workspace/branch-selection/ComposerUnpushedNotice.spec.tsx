// @vitest-environment happy-dom
import { useState } from 'react'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { useAppStore } from '@/store'
import { ComposerUnpushedNotice } from './ComposerUnpushedNotice'

const LOCAL = 'refs/heads/main'
const behind = { base: 'origin/main', branch: 'main', ref: LOCAL, count: 2 }
const getBaseRefDefault = vi.fn(async ({ startFrom }: { startFrom?: string }) => ({
  defaultBaseRef: 'origin/main',
  remoteCount: 1,
  ...(startFrom === LOCAL ? {} : { unpushed: behind })
}))

beforeEach(() => {
  vi.stubGlobal('api', { repos: { getBaseRefDefault } })
  useAppStore.setState({
    repos: [{ id: 'shop', path: '/p/shop', displayName: 'shop', badgeColor: '', addedAt: 1 }]
  })
})
afterEach(() => {
  cleanup()
  useAppStore.setState(useAppStore.getInitialState(), true)
  vi.unstubAllGlobals()
  vi.clearAllMocks()
})

const chosen: (string | undefined)[] = []
function Composer({ fixed = false }: { fixed?: boolean }): React.JSX.Element {
  const [base, setBase] = useState<string | undefined>()
  chosen.push(base)
  return (
    <ComposerUnpushedNotice
      repoId="shop"
      baseBranch={base}
      onBaseBranchChange={fixed ? undefined : setBase}
    />
  )
}

it('says what the new worktree goes without, and starts from the local branch on one press', async () => {
  render(<Composer />)
  const notice = await screen.findByRole('status')
  expect(notice.textContent).toContain(
    'Local main has 2 commits not pushed yet. The new worktree starts from origin/main and does not include them.'
  )
  expect(getBaseRefDefault).toHaveBeenCalledWith(expect.objectContaining({ startFrom: '' }))

  fireEvent.click(screen.getByRole('button', { name: 'Start from local main instead' }))
  expect(chosen.at(-1)).toBe(LOCAL)
  expect(screen.getByRole('status').textContent).toContain(
    'The new worktree now starts from local main, with its 2 unpushed commits.'
  )

  fireEvent.click(screen.getByRole('button', { name: 'Go back to origin/main' }))
  expect(chosen.at(-1)).toBeUndefined()
  await screen.findByRole('button', { name: 'Start from local main instead' })
})

it('only says it where the chosen source decides the start', async () => {
  render(<Composer fixed />)
  await screen.findByRole('status')
  expect(screen.queryByRole('button')).toBeNull()
})

it('says nothing when nothing is left behind', async () => {
  getBaseRefDefault.mockResolvedValueOnce({ defaultBaseRef: 'origin/main', remoteCount: 1 })
  render(<Composer />)
  await waitFor(() => expect(getBaseRefDefault).toHaveBeenCalled())
  await getBaseRefDefault.mock.results[0].value
  expect(screen.queryByRole('status')).toBeNull()
})
