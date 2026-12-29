// @vitest-environment happy-dom
import { cleanup, renderHook } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'
import { appendCommandMarkerCache, commandMarkersAsMessages } from './native-chat-command-marker'
import { useNativeChatDeliveryProjection } from './use-native-chat-delivery-projection'

type Session = Parameters<typeof useNativeChatDeliveryProjection>[1]

afterEach(cleanup)

describe('terminal command feedback', () => {
  it.each(['/clear', '/clear later', '/CLEAR', '/clear\nwith text', '/compact'])(
    'keeps the transcript on %s until the retained session actually changes',
    (command) => {
      const history = [
        { id: 'untimed', timestamp: null },
        { id: 'earlier', timestamp: 15 },
        { id: 'later', timestamp: 120 }
      ]
      const previous = { messages: history } as unknown as Session
      const { result, rerender } = renderHook(
        (session: Session) => useNativeChatDeliveryProjection(null, session),
        { initialProps: previous }
      )
      const scope = { agent: 'claude', paneKey: command, sessionId: 'first' }
      const markers = appendCommandMarkerCache(scope, command, 99)
      const rows = commandMarkersAsMessages(markers)
      expect(rows[0].blocks).toEqual([{ type: 'text', text: 'Terminal command · ' + command }])
      rerender({ ...previous })
      expect(result.current.sessionWithLaunchPrompt.messages).toEqual(history)
      const next = { messages: [{ id: 'new', timestamp: 102 }] } as unknown as Session
      rerender(next)
      expect(result.current.sessionWithLaunchPrompt).toBe(next)
    }
  )

  it('keeps a direct answer from the host', () => {
    const messages = commandMarkersAsMessages([
      { id: 'host', command: '/help', sentAt: 3, output: 'Available commands' }
    ])
    expect(messages[0].blocks).toEqual([{ type: 'text', text: 'Available commands' }])
  })
})
