import { afterEach, expect, it, vi } from 'vitest'
import { useAppStore } from '@/store'
import { resolveBusyPtyCloseSubject, resolveLeafCloseCopyKind } from './terminal-close-copy-kind'

const LEAF = '11111111-1111-4111-8111-111111111111'

afterEach(() => vi.restoreAllMocks())

it('names a CLI that was typed into a shell, and calls any other program a command', () => {
  vi.spyOn(useAppStore, 'getState').mockReturnValue({
    ...useAppStore.getInitialState(),
    terminalLayoutsByTabId: { tab: { root: null, ptyIdsByLeafId: { [LEAF]: 'pty' } } }
  } as never)
  const subject = (program?: string) =>
    resolveBusyPtyCloseSubject('tab', ['pty'], new Map(program ? [['pty', program]] : []))
  expect(subject('claude')).toEqual({ copyKind: 'agent', agent: 'claude' })
  expect(subject('sleep')).toEqual({ copyKind: 'command' })
  expect(subject()).toEqual({ copyKind: 'command' })
  expect(resolveLeafCloseCopyKind('tab', LEAF, 'claude')).toBe('agent')
  expect(resolveLeafCloseCopyKind('tab', LEAF, 'node')).toBe('command')
})
