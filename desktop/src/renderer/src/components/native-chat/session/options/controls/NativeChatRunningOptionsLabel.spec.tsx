// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeAll, expect, it, vi } from 'vitest'
import { TooltipProvider } from '@/components/ui/tooltip'
import { NativeChatComposerActions } from '../../../composer/controls/NativeChatComposerActions'
import type * as UnbuiltEntries from '../../../../../../../shared/murcott/unbuilt-entries'
import type {
  RunningSessionOptions,
  SessionOptionDescriptor,
  SessionOptionsSurface
} from '../../../../../../../shared/native-chat/input/native-chat-session-options'

const modelMenu = vi.hoisted(() => ({ built: false }))
vi.mock('../../../../../../../shared/murcott/unbuilt-entries', async (original) => {
  const real = await original<typeof UnbuiltEntries>()
  return {
    ...real,
    isBuilt: (id: string) => (modelMenu.built && id === 'chat.modelMenu') || real.isBuilt(id)
  }
})
afterEach(() => {
  modelMenu.built = false
})

beforeAll(() => {
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe() {}
      disconnect() {}
      unobserve() {}
    }
  )
})
afterEach(cleanup)

const MODEL: SessionOptionDescriptor = {
  id: 'model',
  label: 'Model',
  category: 'model',
  transport: 'agent-session',
  settable: true,
  valueSource: 'applied',
  kind: {
    type: 'select',
    currentValue: 'claude-fable-5-2',
    choices: [
      { value: 'claude-fable-5-2', label: 'Fable 5.2' },
      { value: 'claude-opus-5-6', label: 'Opus 5.6' }
    ]
  }
}
const setOption = vi.fn()

function show(running?: RunningSessionOptions): void {
  cleanup()
  const surface: SessionOptionsSurface = {
    ...(running ? { running } : {}),
    getSnapshot: () => [MODEL],
    setOption,
    invokeAction: async () => ({ snapshot: [MODEL] }),
    subscribe: () => () => {}
  }
  const nothing = (): void => {}
  render(
    <NativeChatComposerActions
      attachDisabled={false}
      dictationDisabled={false}
      sendDisabled={false}
      isWorking={false}
      isDictating={false}
      isDictationHoldMode={false}
      onAttach={nothing}
      onDictationToggle={nothing}
      onDictationHoldStart={nothing}
      onDictationHoldEnd={nothing}
      onSend={nothing}
      sessionOptionsSurface={surface}
      sessionOptionsSnapshot={[MODEL]}
      agent="claude"
    />,
    { wrapper: TooltipProvider }
  )
}
const label = (): HTMLElement | null =>
  document.querySelector<HTMLElement>('[data-native-chat-running-options]')

it('names what the session runs with, as words that open nothing', () => {
  show({ model: 'claude-opus-5-6', effort: 'high' })
  expect(label()?.textContent).toBe('Last reported: Opus 5.6 · High')
  expect(label()?.closest('button')).toBeNull()
  fireEvent.pointerDown(label()!, { button: 0 })
  fireEvent.click(label()!)
  expect(document.querySelector('[role="menu"],[role="listbox"],[role="dialog"]')).toBeNull()
  expect(screen.queryByRole('button', { name: /Fable|Opus|Model/ })).toBeNull()
  expect(setOption).not.toHaveBeenCalled()
})

it('leaves out an effort that is not known, and says nothing without a model', () => {
  show({ model: 'claude-opus-5-6[1m]' })
  expect(label()?.textContent).toBe('Last reported: Opus 5.6 (1M context)')
  show({ effort: 'high' })
  expect(label()).toBeNull()
  expect(screen.queryByRole('button', { name: /Fable|Opus|Model/ })).toBeNull()
})

it('names no effort for a model that New bot says has none, whatever the CLI reports', () => {
  for (const model of ['haiku', 'claude-haiku-5-5', 'claude-haiku-5-5-20261001']) {
    show({ model, effort: 'medium' })
    expect(label()?.textContent, model).toMatch(/^Last reported: Haiku[^·]*$/)
    expect(label()?.title, model).not.toMatch(/effort|Medium/)
  }
  show({ model: 'claude-haiku-5-5', effort: 'medium' })
  expect(label()?.textContent).toBe('Last reported: Haiku 5.5')
  // One that the list does not have is taken at the CLI's word.
  show({ model: 'claude-novel-9', effort: 'medium' })
  expect(label()?.textContent).toBe('Last reported: Novel 9 · Medium')
})

it('offers no model before a start while the host cannot say which there are', () => {
  show()
  expect(label()).toBeNull()
  expect(screen.queryByRole('button', { name: /Fable|Opus|Model/ })).toBeNull()
})

it('keeps the picker where nothing is started yet, once the model menu is built', () => {
  modelMenu.built = true
  show()
  expect(label()).toBeNull()
  expect(screen.getByRole('button', { name: /Fable 5\.2/ })).toBeTruthy()
})
