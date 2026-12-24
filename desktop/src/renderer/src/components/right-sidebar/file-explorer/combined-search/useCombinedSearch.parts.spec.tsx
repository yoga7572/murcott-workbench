// @vitest-environment happy-dom
// A text search of a very large folder takes many seconds: what is found is on screen while the host
// still looks, the field says so, and a search nobody waits for any more is ended on the host.
import { act, cleanup, render, screen } from '@testing-library/react'
import { useState } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useAppStore } from '@/store'
import { TooltipProvider } from '@/components/ui/tooltip'
import { createCompatibleRuntimeStatusResponse } from '@/runtime/rpc/testing/runtime-compatibility-test-fixture'
import type { SearchResult } from '../../../../../../shared/file-search/code-search-types'
import { CombinedSearchRowView } from './CombinedSearchRowView'
import type { NameMatchRowActions } from './use-name-match-row-actions'
import { useCombinedSearch } from './useCombinedSearch'

const initialState = useAppStore.getState()
const REPO_ID = 'repo-parts'
const WORKTREE_ID = `${REPO_ID}::/repo`

type Search = {
  params: { query: string; batches?: boolean }
  answer: (result: SearchResult) => void
  unsubscribe: ReturnType<typeof vi.fn>
}
const searches: Search[] = []

function resultOf(files: string[], more: Partial<SearchResult> = {}): SearchResult {
  return {
    files: files.map((name) => ({
      filePath: `/repo/${name}`,
      relativePath: name,
      matches: [{ line: 1, column: 1, matchLength: 4, lineContent: 'cart' }],
      matchCount: 1
    })),
    totalMatches: files.length,
    truncated: false,
    ...more
  }
}

/** How many files each render showed, to catch a moment without them. */
const shownPerRender: number[] = []
const mounted: { field: ReturnType<typeof useCombinedSearch> | null } = { field: null }
function field(): ReturnType<typeof useCombinedSearch> {
  if (!mounted.field) {
    throw new Error('field not mounted')
  }
  return mounted.field
}

function FieldHost(): null {
  const [query, setQuery] = useState('cart')
  mounted.field = useCombinedSearch({
    activeWorktreeId: WORKTREE_ID,
    worktreePath: '/repo',
    query,
    setQuery,
    nameMatches: { total: 0, matches: [] },
    namesLoading: false,
    namesError: null,
    onOpenName: () => undefined,
    onShowAllNames: () => undefined,
    initial: { text: 'cart', textLatch: false, allowShort: false, seeded: false }
  })
  shownPerRender.push(fileRows().length)
  return null
}

function fileRows(): string[] {
  const { model } = field().results
  return Array.from({ length: model.count }, (_, index) => model.getRow(index)).flatMap((row) =>
    row?.type === 'file' ? [row.fileResult.relativePath] : []
  )
}
function textHeading() {
  const { model } = field().results
  return Array.from({ length: model.count }, (_, index) => model.getRow(index)).find(
    (row) => row?.type === 'section' && row.section === 'text'
  )
}

/** The text of every row on screen. */
function textWords(): string {
  const { model } = field().results
  const view = render(
    <TooltipProvider>
      {Array.from({ length: model.count }, (_, index) => model.getRow(index)).map((row, index) =>
        row && row.type !== 'match' && row.type !== 'file' ? (
          <CombinedSearchRowView
            key={index}
            row={row}
            index={index}
            active={false}
            onActivate={() => undefined}
            query="cart"
            // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: no row here has actions.
            rowActions={{} as NameMatchRowActions}
            toNode={() => null}
            workspaceId={WORKTREE_ID}
            onMenuClosed={() => undefined}
          />
        ) : null
      )}
    </TooltipProvider>
  )
  const words = view.container.textContent ?? ''
  view.unmount()
  return words
}

/** Lets fake time pass, then drains the promise chains a search crosses. */
async function wait(ms = 1000): Promise<void> {
  await act(async () => {
    vi.advanceTimersByTime(ms)
  })
  for (let turn = 0; turn < 12; turn += 1) {
    await act(async () => {
      await Promise.resolve()
    })
  }
}

async function started(): Promise<Search> {
  act(() => field().field.onSearchText())
  await wait()
  const search = searches.at(-1)
  if (!search) {
    throw new Error('no search reached the host')
  }
  return search
}

beforeEach(() => {
  vi.useFakeTimers()
  searches.length = 0
  shownPerRender.length = 0
  useAppStore.setState({
    activeWorktreeId: WORKTREE_ID,
    repos: [
      {
        id: REPO_ID,
        path: '/repo',
        displayName: 'repo',
        badgeColor: '#000',
        addedAt: 0,
        executionHostId: 'runtime:env-parts'
      }
    ]
  })
  Object.assign(window, {
    api: {
      ...window.api,
      runtimeEnvironments: {
        ...window.api?.runtimeEnvironments,
        call: async () => createCompatibleRuntimeStatusResponse(),
        cancelSubscription: async () => undefined,
        subscribe: async (
          args: { method: string; params: Search['params'] },
          handlers: { onResponse: (response: unknown) => void }
        ) => {
          const unsubscribe = vi.fn()
          if (args.method === 'files.search') {
            const answer = (result: SearchResult): void =>
              handlers.onResponse({ id: 's', ok: true, result, _meta: { runtimeId: 'r' } })
            searches.push({ params: args.params, answer, unsubscribe })
          } else {
            queueMicrotask(() => handlers.onResponse(createCompatibleRuntimeStatusResponse()))
          }
          return { unsubscribe }
        }
      }
    }
  })
})

afterEach(() => {
  cleanup()
  mounted.field = null
  vi.useRealTimers()
  useAppStore.setState(initialState, true)
})

describe('AC-2.2.4 text results while the search goes on', () => {
  it('shows each part as it comes, below what is there, and says that it still looks', async () => {
    render(<FieldHost />)
    const search = await started()
    expect(search.params.batches).toBe(true)
    expect(fileRows()).toEqual([])

    act(() => search.answer(resultOf(['m.ts'], { incomplete: true })))
    await wait(0)
    expect(fileRows()).toEqual(['m.ts'])
    expect(textHeading()).toMatchObject({ searching: true, count: '1' })
    expect(field().field.loading).toBe(true)
    expect(search.unsubscribe).not.toHaveBeenCalled()

    act(() => search.answer(resultOf(['a.ts', 'z.ts'], { incomplete: true })))
    await wait(0)
    expect(fileRows()).toEqual(['m.ts', 'a.ts', 'z.ts'])
    expect(field().results.announcement).toBeNull()

    // The whole answer is in order of name; what is on screen stays where it is.
    act(() => search.answer(resultOf(['a.ts', 'b.ts', 'm.ts', 'z.ts'])))
    await wait(0)
    expect(fileRows()).toEqual(['m.ts', 'a.ts', 'z.ts', 'b.ts'])
    expect(textHeading()).toEqual({ type: 'section', section: 'text', count: '4' })
    expect(field().field.loading).toBe(false)
    expect(search.unsubscribe).toHaveBeenCalled()
    // Never fewer than before: the rows do not blink when a part or the whole answer comes.
    expect(shownPerRender).toEqual([...shownPerRender].sort((a, b) => a - b))
  })

  it('ends the search on the host when the text is changed, and shows nothing more of it', async () => {
    render(<FieldHost />)
    const search = await started()
    act(() => search.answer(resultOf(['m.ts'], { incomplete: true })))
    await wait(0)
    act(() => field().field.onQueryChange('cars'))
    await wait(0)
    expect(search.unsubscribe).toHaveBeenCalled()
    act(() => search.answer(resultOf(['late.ts'], { incomplete: true })))
    await wait()
    expect(fileRows()).toEqual([])
    expect(field().field.loading).toBe(false)
  })

  it('ends the search on the host when the panel is closed', async () => {
    const panel = render(<FieldHost />)
    const search = await started()
    act(() => search.answer(resultOf(['m.ts'], { incomplete: true })))
    await wait(0)
    panel.unmount()
    await wait(0)
    expect(search.unsubscribe).toHaveBeenCalled()
  })

  it('keeps what is on screen when the host does not finish in time, and says there may be more', async () => {
    render(<FieldHost />)
    const search = await started()
    act(() => search.answer(resultOf(['m.ts', 'a.ts'], { incomplete: true })))
    await wait(16_000)
    expect(search.unsubscribe).toHaveBeenCalled()
    expect(fileRows()).toEqual(['m.ts', 'a.ts'])
    expect(textHeading()).toEqual({ type: 'section', section: 'text', count: '2+' })
    expect(field().field.loading).toBe(false)
  })

  it('still says so when the time is up and nothing was found yet', async () => {
    render(<FieldHost />)
    await started()
    await wait(16_000)
    const { model } = field().results
    const rows = Array.from({ length: model.count }, (_, index) => model.getRow(index))
    expect(rows).toContainEqual(expect.objectContaining({ type: 'error', section: 'text' }))
    expect(field().field.loading).toBe(false)
  })

  it('says that the time ran out, and never that there are too many when there is none', async () => {
    const time = 'Time ran out; results may be incomplete'
    const many = 'Too many matches'
    const cases: [SearchResult, string | null, string][] = [
      [resultOf([], { truncated: true, stoppedBy: 'time' }), time, time],
      [
        resultOf(['a.ts'], { truncated: true, stoppedBy: 'time' }),
        time,
        `1+ text matches. ${time}`
      ],
      [
        resultOf(['a.ts'], { truncated: true, stoppedBy: 'limit' }),
        many,
        `1+ text matches. ${many}`
      ],
      [
        resultOf([], { truncated: true, stoppedBy: 'part' }),
        'Not all was searched; results may be incomplete',
        'Not all was searched; results may be incomplete'
      ],
      [
        resultOf([], { truncated: true }),
        'Not all was searched; results may be incomplete',
        'Not all was searched; results may be incomplete'
      ]
    ]
    for (const [answer, words, spoken] of cases) {
      const panel = render(<FieldHost />)
      const search = await started()
      act(() => search.answer(answer))
      await wait(0)
      const shown = textWords()
      expect(shown).toContain(words)
      expect(shown.includes(many)).toBe(words === many)
      expect(field().results.announcement?.message).toBe(spoken)
      panel.unmount()
      act(() => useAppStore.setState({ fileSearchStateByWorktree: {} }))
    }
  })

  it('writes the words for it beside the number', () => {
    const view = (searching?: true) => (
      <CombinedSearchRowView
        row={{ type: 'section', section: 'text', count: '12', ...(searching ? { searching } : {}) }}
        index={0}
        active={false}
        onActivate={() => undefined}
        query=""
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a heading has no actions.
        rowActions={{} as NameMatchRowActions}
        toNode={() => null}
        workspaceId={WORKTREE_ID}
        onMenuClosed={() => undefined}
      />
    )
    const shown = render(view(true))
    expect(screen.getByText('Searching…')).toBeTruthy()
    expect(shown.container.textContent).toContain('12')
    shown.rerender(view())
    expect(screen.queryByText('Searching…')).toBeNull()
  })
})
