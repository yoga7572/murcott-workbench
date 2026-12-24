import { describe, expect, it } from 'vitest'
import {
  agentToolDisplayName,
  agentToolPreviewInput,
  formatAgentToolPreviewLine
} from './agent-tool-preview'

describe('agent-tool-preview', () => {
  it('handles non-string toolName and toolInput runtime payloads without throwing', () => {
    const malformedPayloads: unknown[] = [{ command: 'ls' }, ['a', 'b'], 42, true, null, undefined]
    for (const payload of malformedPayloads) {
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test intentionally injects unvalidated runtime wire payloads to verify the string guard.
      const asString = payload as string
      expect(agentToolDisplayName(asString)).toBe('')
      expect(agentToolPreviewInput({ toolName: 'Bash', toolInput: asString }, false)).toBe('')
      expect(agentToolPreviewInput({ toolName: asString, toolInput: 'ls' }, false)).toBe('')
      expect(agentToolPreviewInput({ toolName: asString, toolInput: '  bare  ' }, true)).toBe(
        'bare'
      )
      expect(formatAgentToolPreviewLine({ toolName: 'Bash', toolInput: asString }, false)).toBe(
        'Bash'
      )
      expect(formatAgentToolPreviewLine({ toolName: asString, toolInput: asString }, true)).toBe('')
    }
  })

  it('says a question in its own words, and names the tool where only its raw input is known', () => {
    const line = (toolInput: string): string =>
      formatAgentToolPreviewLine({ toolName: 'AskUserQuestion', toolInput }, false)
    expect(line('午餐吃麵還是飯？')).toBe('午餐吃麵還是飯？')
    expect(line('')).toBe('question')
    expect(formatAgentToolPreviewLine({ toolName: 'Bash', toolInput: 'ls' }, false)).toBe(
      'Bash: ls'
    )
  })
})
