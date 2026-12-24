// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { TooltipProvider } from '@/components/ui/tooltip'
import type { AgentJournalRenderItem } from '../../../../../../shared/agent-session/journal/agent-session-journal-types'
import { decodeClaudeTranscriptLine } from '../../../../../../main/native-chat/transcript-decoding/transcript-line-decoders-claude'
import { editFilesFromToolPair } from '../../../../../../shared/native-chat/tools/native-chat-edit-normalize'
import type { NativeChatMessage } from '../../../../../../shared/native-chat/native-chat-types'
import { projectStructuredItemsToNativeChat } from '../../../../../../shared/agent-session/view/structured-agent-session-projection'
import { NativeChatFileOpenContext } from '../../links/actions/native-chat-link-click-context'
import type { NativeChatFileOpener } from '../../links/actions/use-native-chat-file-link-click'
import type { NativeChatFileGitChange } from '../../links/actions/native-chat-file-git-diff'
import type { NativeChatLiveSession } from '../../session/terminal/read/native-chat-live-session-contract'
import { NativeChatMessageList } from '../../NativeChatMessageList'

vi.mock('@/lib/window-activity/use-window-active', () => ({
  useWindowActive: (enabled: boolean) => enabled
}))
// The list draws only the rows its viewport holds.
beforeEach(() => {
  vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockReturnValue(600)
  vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(600)
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue(
    new DOMRect(0, 0, 800, 600)
  )
})
afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
})

type Body = AgentJournalRenderItem['body']
const call = (name: string, input: unknown, more: object = {}): Body => ({
  kind: 'tool-call',
  name,
  input,
  state: 'completed',
  output: { head: 'done', byteLength: 4, digest: 'd', truncated: false },
  ...more
})
const edit = (path: string, before: string, after: string, more?: object): Body =>
  call('Edit', { file_path: path, old_string: before, new_string: after }, more)
const created = (path: string, text: string): Body =>
  call(
    'Write',
    { file_path: path, content: text },
    {
      editPatch: {
        filePath: path,
        created: true,
        hunks: [{ oldStart: 0, oldLines: 0, newStart: 1, newLines: 1, lines: [`+${text}`] }]
      }
    }
  )

/** One turn as the host's journal keeps it: the prompt, its record, the steps, the answer. */
function turn(steps: Body[], state: 'running' | 'completed' = 'completed') {
  const bodies: [string, Body][] = [
    ['ask', { kind: 'message', role: 'user', blocks: [{ type: 'text', text: 'go' }] }],
    ['turn', { kind: 'turn', turnId: 'turn', state, startedAt: 1, userItemId: 'ask' } as Body],
    ...steps.map((body, index): [string, Body] => [`step-${index}`, body]),
    ['answer', { kind: 'message', role: 'assistant', blocks: [{ type: 'text', text: 'All set' }] }]
  ]
  return bodies.map(([itemId, body], index): AgentJournalRenderItem => ({
    itemId,
    revision: 1,
    body,
    sequence: index + 1,
    observedAt: index + 1,
    turnScope: { kind: 'turn', turnItemId: 'turn' }
  }))
}

const BOT = { name: 'Ada', src: null, fallback: 'A' }
function chat(
  messages: NativeChatMessage[],
  options: { items?: AgentJournalRenderItem[]; working?: boolean; opener?: NativeChatFileOpener }
) {
  const session: NativeChatLiveSession = {
    messages,
    agent: 'claude',
    sessionId: 's1',
    status: 'ready',
    readPhase: 'ready',
    hasMore: false,
    loadingEarlier: false,
    olderHistoryGeneration: 0,
    loadEarlier: async () => 'applied'
  }
  return render(
    <TooltipProvider>
      <NativeChatFileOpenContext value={options.opener}>
        <NativeChatMessageList
          session={session}
          journalItems={options.items}
          turnBot={options.items ? BOT : null}
          isWorking={options.working === true}
          expandSignal={false}
        />
      </NativeChatFileOpenContext>
    </TooltipProvider>
  )
}
const botChat = (
  items: AgentJournalRenderItem[],
  options: { working?: boolean; opener?: NativeChatFileOpener } = {}
) => chat(projectStructuredItemsToNativeChat(items), { items, ...options })

const rowButtons = () => screen.queryAllByTitle(/^Show diff: /)
const rows = () =>
  rowButtons().map(
    (button) => button.textContent?.replace('Show diff: ', '').split(/(?<=[a-z])\+/)[0]
  )
const NOTE = 'Files changed by a command are not listed here.'

function opener(change: NativeChatFileGitChange): NativeChatFileOpener {
  return {
    worktreeId: 'folder:1',
    worktreePath: '/w',
    resolvePath: (href) => href,
    destinationFor: () => 'editor',
    open: vi.fn(),
    gitChange: vi.fn(async () => change),
    openGitDiff: vi.fn()
  }
}

describe("a member's chat", () => {
  it('lists each file the turn changed once, marked new or modified', () => {
    botChat(
      turn([
        edit('/w/src/a.ts', '1', '2'),
        edit('/w/b.ts', '1', '2'),
        created('/w/new.ts', 'x'),
        edit('/w/src/a.ts', '3', '4'),
        edit('/w/no.ts', '1', '2', { state: 'failed' })
      ])
    )
    expect(screen.getByText('3 changed files')).toBeTruthy()
    expect(rows()).toEqual(['a.ts/w/src/Modified', 'b.ts/w/Modified', 'new.ts/w/New'])
    expect(screen.queryByText(NOTE)).toBeNull()
  })

  it('draws no card for a turn that only ran commands, and says so beside edits', () => {
    botChat(turn([call('Bash', { command: 'touch x' })]))
    expect(screen.queryByText(/changed file/)).toBeNull()
    expect(screen.queryByText(NOTE)).toBeNull()
    cleanup()
    botChat(turn([call('Bash', { command: 'touch x' }), edit('/w/a.ts', '1', '2')]))
    expect(screen.getByText('1 changed file')).toBeTruthy()
    expect(screen.getByText(NOTE)).toBeTruthy()
  })

  it('lists a changed notebook, whose old text is not known', () => {
    botChat(turn([call('NotebookEdit', { notebook_path: '/w/n.ipynb', new_source: 'x = 1' })]))
    expect(rows()).toEqual(['n.ipynb/w/Modified'])
  })

  // Only a hook told of the write, so its result object is all there is to go by.
  it.each([
    ['create', 'New'],
    ['update', 'Modified']
  ])('marks a written file by what the hook says of it: %s', (type, mark) => {
    const head = JSON.stringify({ type, filePath: '/w/f.ts', content: 'x' })
    const output = { head, byteLength: head.length, digest: 'd', truncated: false }
    botChat(turn([call('Write', { file_path: '/w/f.ts', content: 'x' }, { output })]))
    expect(rows()).toEqual([`f.ts/w/${mark}`])
  })

  it('waits for the end of the turn', () => {
    botChat(turn([edit('/w/a.ts', '1', '2')], 'running'), { working: true })
    expect(screen.queryByText(/changed file/)).toBeNull()
  })

  it("opens git's diff where there is one", async () => {
    const entry = { path: 'a.ts', status: 'modified', area: 'unstaged' } as const
    const git = opener({ kind: 'changed', entry })
    botChat(turn([edit('/w/a.ts', '1', '2')]), { opener: git })
    fireEvent.click(rowButtons()[0]!)
    await waitFor(() => expect(git.openGitDiff).toHaveBeenCalledWith({ kind: 'changed', entry }))
    expect(screen.queryByText(/edits of this turn/)).toBeNull()
  })

  it('words a folder that belongs to a repository elsewhere as it is', async () => {
    botChat(turn([edit('/w/a.ts', '1', '2')]), {
      opener: opener({ kind: 'repository-elsewhere' })
    })
    fireEvent.click(rowButtons()[0]!)
    await screen.findByText(/part of a git repository kept elsewhere/)
    expect(screen.queryByText(/is not a git repository/)).toBeNull()
  })

  it('shows every edit of the file, in order, in a folder without git', async () => {
    const plain = opener({ kind: 'not-a-repository' })
    botChat(turn([edit('/w/a.ts', 'one', 'two'), edit('/w/a.ts', 'three', 'four')]), {
      opener: plain
    })
    fireEvent.click(rowButtons()[0]!)
    await screen.findByText(
      'This folder is not a git repository. These are the edits of this turn.'
    )
    expect(plain.openGitDiff).not.toHaveBeenCalled()
    await waitFor(() => {
      const text = document.body.textContent ?? ''
      const at = ['one', 'two', 'three', 'four'].map((word) => text.indexOf(word))
      expect(at.every((place) => place >= 0)).toBe(true)
      expect(at).toEqual(at.toSorted((left, right) => left - right))
    })
  })
})

it('lists the files in the chat of a terminal tab, read from the same file of the CLI', () => {
  const line = (type: string, id: string, content: unknown, more: object = {}) =>
    decodeClaudeTranscriptLine(
      JSON.stringify({
        type,
        uuid: id,
        timestamp: '2026-01-01T00:00:00Z',
        message: { role: type, content },
        ...more
      }),
      id
    )
  const use = (id: string, name: string, input: object) =>
    line('assistant', `use-${id}`, [{ type: 'tool_use', id, name, input }])
  const answer = (id: string, content: string, toolUseResult: unknown, isError = false) =>
    line(
      'user',
      `result-${id}`,
      [{ type: 'tool_result', tool_use_id: id, content, is_error: isError }],
      {
        toolUseResult
      }
    )
  const messages = [
    line('user', 'ask', 'go'),
    use('1', 'Write', { file_path: '/w/new.ts', content: 'x\n' }),
    answer('1', 'File created successfully at: /w/new.ts', { type: 'create', structuredPatch: [] }),
    use('2', 'Edit', { file_path: '/w/a.ts', old_string: '1', new_string: '2' }),
    answer('2', 'updated', {
      filePath: '/w/a.ts',
      structuredPatch: [{ oldStart: 1, oldLines: 1, newStart: 1, newLines: 1, lines: ['-1', '+2'] }]
    }),
    use('3', 'Edit', { file_path: '/w/no.ts', old_string: '1', new_string: '2' }),
    answer('3', "The user doesn't want to proceed", 'User rejected tool use', true),
    line('assistant', 'answer', [{ type: 'text', text: 'All set' }])
  ].flatMap((message, index) => (message ? [{ ...message, transcriptOrder: index }] : []))
  chat(messages, {})
  expect(rows()).toEqual(['new.ts/w/New', 'a.ts/w/Modified'])
})

it.each([500, 3000])(
  'shows old and new of a file rewritten whole, with true counts: %i lines',
  (n) => {
    const many = (sign: string) => Array.from({ length: n }, (_, index) => `${sign}${index}`)
    const result = (id: string) =>
      decodeClaudeTranscriptLine(
        JSON.stringify({
          type: 'user',
          uuid: id,
          timestamp: '2026-01-01T00:00:00Z',
          message: {
            role: 'user',
            content: [{ type: 'tool_result', tool_use_id: 'w', content: 'updated' }]
          },
          toolUseResult: {
            type: 'update',
            filePath: '/w/a.ts',
            structuredPatch: [
              {
                oldStart: 1,
                oldLines: n,
                newStart: 1,
                newLines: n,
                lines: [...many('-'), ...many('+')]
              }
            ]
          }
        }),
        id
      )
    const block = result('r')?.blocks[0]
    const patch = block?.type === 'tool-result' ? block.editPatch : undefined
    const whole = {
      filePath: '/w/a.ts',
      hunks: [
        { oldStart: 1, oldLines: n, newStart: 1, newLines: n, lines: [...many('-'), ...many('+')] }
      ]
    }
    // As the terminal's reader cuts it, and as a host that sends all of it leaves it to the card.
    for (const editPatch of n > 1000 ? [patch, whole] : [patch]) {
      const [file] =
        editFilesFromToolPair({
          name: 'Write',
          input: { file_path: '/w/a.ts' },
          result: { output: 'updated', editPatch }
        }) ?? []
      expect(file).toMatchObject({ added: n, removed: n, truncated: true })
      const kept = (kind: string) => file!.lines.filter((line) => line.kind === kind)
      expect(kept('del').length).toBeGreaterThan(100)
      expect(kept('add').length).toBeGreaterThan(100)
      expect(kept('add')[0]).toMatchObject({ text: '0', newLineNumber: 1 })
      expect(kept('gap')).toHaveLength(1)
    }
    botChat(turn([call('Write', { file_path: '/w/a.ts' }, { editPatch: patch })]))
    expect(screen.getByText('Only part is shown')).toBeTruthy()
    expect(screen.getAllByText(`+${n}`).length).toBeGreaterThan(0)
  }
)
