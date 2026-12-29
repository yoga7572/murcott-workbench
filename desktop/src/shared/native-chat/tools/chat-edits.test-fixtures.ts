import type { NativeChatBlock, NativeChatMessage } from '../native-chat-types'
import { boundEditPatch } from './native-chat-edit-patch'

// The wire boundary between the main transcript reader and the web chat.
// The reader verifies these messages against raw Claude records, and the renderer
// consumes the very same expectations without pulling the host into the page.
export function fileEdits(): NativeChatMessage[] {
  const items: NativeChatMessage[] = []
  const row = (id: string, role: NativeChatMessage['role'], block: NativeChatBlock) => {
    items.push({
      id,
      role,
      blocks: [block],
      source: 'transcript',
      timestamp: 1767225600000,
      transcriptOrder: items.length
    })
  }
  const edit = (file_path: string) => ({ file_path, old_string: '1', new_string: '2' })
  row('ask', 'user', { type: 'text', text: 'go' })
  row('use-1', 'assistant', {
    type: 'tool-call',
    name: 'Write',
    callId: '1',
    input: { file_path: '/w/new.ts', content: 'x\n' }
  })
  row('result-1', 'tool', {
    type: 'tool-result',
    callId: '1',
    output: 'File created successfully at: /w/new.ts'
  })
  row('use-2', 'assistant', {
    type: 'tool-call',
    name: 'Edit',
    callId: '2',
    input: edit('/w/a.ts')
  })
  row('result-2', 'tool', {
    type: 'tool-result',
    callId: '2',
    output: 'updated',
    editPatch: {
      filePath: '/w/a.ts',
      hunks: [{ oldStart: 1, oldLines: 1, newStart: 1, newLines: 1, lines: ['-1', '+2'] }]
    }
  })
  row('use-3', 'assistant', {
    type: 'tool-call',
    name: 'Edit',
    callId: '3',
    input: edit('/w/no.ts')
  })
  row('result-3', 'tool', {
    type: 'tool-result',
    callId: '3',
    output: "The user doesn't want to proceed",
    isError: true
  })
  row('answer', 'assistant', { type: 'text', text: 'All set' })
  return items
}

export function rewrittenFile(n: number) {
  const many = (sign: string) => Array.from({ length: n }, (_, index) => `${sign}${index}`)
  const whole = {
    filePath: '/w/a.ts',
    hunks: [
      { oldStart: 1, oldLines: n, newStart: 1, newLines: n, lines: [...many('-'), ...many('+')] }
    ]
  }
  return { whole, patch: boundEditPatch(whole, 400, undefined, 0) }
}
