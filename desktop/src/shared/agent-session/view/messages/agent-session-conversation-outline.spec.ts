import { describe, expect, it } from 'vitest'
import {
  assistantReplyProse,
  nativeChatTurnReplyPreviews
} from './agent-session-conversation-outline'

describe('assistantReplyProse', () => {
  it('leaves out code fenced with tildes, as with backticks', () => {
    const text = ['Run this:', '~~~sh', 'pnpm install', '~~~', 'Then restart.'].join('\n')

    expect(assistantReplyProse([{ type: 'text', text }])).toBe('Run this: Then restart.')
  })

  it('keeps a backtick block open across a tilde line inside it', () => {
    const text = ['Example:', '```md', '~~~', 'hidden code', '```', 'Then restart.'].join('\n')

    expect(assistantReplyProse([{ type: 'text', text }])).toBe('Example: Then restart.')
  })

  it('drops inline visual and webhook directive lines from the preview', () => {
    const text = [
      'Here is the breakdown:',
      '',
      '  ::murcott-visual{file="latency.html" title="Latency"}',
      '::murcott-webhook{hook="wh_0123456789abcdef"}',
      '',
      'P99 dropped by 40%.'
    ].join('\n')

    expect(assistantReplyProse([{ type: 'text', text }])).toBe(
      'Here is the breakdown: P99 dropped by 40%.'
    )
  })

  it('keeps inline directive mentions and over-indented lines as prose', () => {
    const inline = 'Use ::murcott-visual{file="chart.html"} to embed a chart.'
    expect(assistantReplyProse([{ type: 'text', text: inline }])).toBe(inline)

    const indented = '    ::murcott-visual{file="chart.html"}'
    expect(assistantReplyProse([{ type: 'text', text: indented }])).toBe(
      '::murcott-visual{file="chart.html"}'
    )
  })
})

describe('nativeChatTurnReplyPreviews', () => {
  it('falls back to earlier turn prose when the last assistant messages are directive-only', () => {
    const previews = nativeChatTurnReplyPreviews(
      [
        { role: 'user', blocks: [{ type: 'text', text: 'Show latency' }] },
        { role: 'assistant', blocks: [{ type: 'text', text: 'P99 dropped by 40%.' }] },
        {
          role: 'assistant',
          blocks: [{ type: 'text', text: '::murcott-visual{file="latency.html" title="Latency"}' }]
        },
        {
          role: 'assistant',
          blocks: [{ type: 'text', text: '::murcott-webhook{hook="wh_0123456789abcdef"}' }]
        }
      ],
      ['turn-1', 'turn-1', 'turn-1', 'turn-1']
    )

    expect(previews.get('turn-1')).toBe('P99 dropped by 40%.')
  })
})
