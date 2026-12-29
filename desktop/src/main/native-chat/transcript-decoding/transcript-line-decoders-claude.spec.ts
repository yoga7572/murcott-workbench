import { describe, expect, it } from 'vitest'
import {
  fileEdits,
  rewrittenFile
} from '../../../shared/native-chat/tools/chat-edits.test-fixtures'
import {
  decodeClaudeChatTranscriptLine,
  decodeClaudeTranscriptLine
} from './transcript-line-decoders-claude'

it('decodes file creations, edits and rejections into the chat transcript contract', () => {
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
  expect(messages).toEqual(fileEdits())
})

it.each([500, 3000])('retains a bounded rewrite and exact totals for %i lines', (n) => {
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
  expect(patch).toEqual(rewrittenFile(n).patch)
})

function compactBoundaryLine(isSidechain: boolean): string {
  return JSON.stringify({
    type: 'system',
    subtype: 'compact_boundary',
    uuid: 'b1',
    sessionId: 'session-1',
    timestamp: '2026-01-01T00:00:00.000Z',
    content: 'Conversation compacted',
    isSidechain,
    compactMetadata: { trigger: 'auto', preTokens: 120000 }
  })
}

describe.each([
  ['decodeClaudeTranscriptLine', decodeClaudeTranscriptLine],
  ['decodeClaudeChatTranscriptLine', decodeClaudeChatTranscriptLine]
])('%s compact boundaries', (_name, decode) => {
  it('decodes a main-chain boundary into one compaction status row', () => {
    const decoded = decode(compactBoundaryLine(false), 'fallback')
    expect(decoded).toMatchObject({ id: 'b1', role: 'system', source: 'transcript' })
    expect(decoded?.blocks).toEqual([
      {
        type: 'text',
        text: 'Context compacted',
        presentation: 'compaction',
        compaction: { tokensBefore: 120000 }
      }
    ])
  })

  it('drops a sidechain boundary', () => {
    expect(decode(compactBoundaryLine(true), 'fallback')).toBeNull()
  })
})
