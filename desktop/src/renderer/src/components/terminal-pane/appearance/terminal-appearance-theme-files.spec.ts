// @vitest-environment happy-dom
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { getDefaultSettings } from '../../../../../shared/murcott-profiles/constants'

// happy-dom has no canvas, so xterm cannot open; the pane's options still live on the real Terminal.
vi.mock('@/lib/pane-manager/pane-lifecycle', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  openTerminal: () => {}
}))

const { PaneManager } = await import('@/lib/pane-manager/pane-manager')
const { applyTerminalAppearance } = await import('./terminal-appearance')

let manager: InstanceType<typeof PaneManager>

beforeEach(() => {
  vi.stubGlobal('requestAnimationFrame', () => 1)
  vi.stubGlobal('cancelAnimationFrame', () => {})
  manager = new PaneManager(document.body.appendChild(document.createElement('div')), {
    linkOpenHint: () => ''
  })
})

afterEach(() => {
  manager.destroy()
  document.body.replaceChildren()
  vi.unstubAllGlobals()
})

it('recolours a terminal that is already open when the window turns light or dark', () => {
  const pane = manager.createInitialPane({ focus: false })
  const apply = (systemPrefersDark: boolean): (string | undefined)[] => {
    applyTerminalAppearance(
      manager,
      getDefaultSettings('/home/user'),
      systemPrefersDark,
      new Map(),
      'false',
      new Map(),
      new Map()
    )
    const { background, foreground, blue } = pane.terminal.options.theme ?? {}
    return [background, foreground, blue]
  }
  expect(apply(false)).toEqual(['#fffcf0', '#403e3c', '#205ea6'])
  expect(apply(true)).toEqual(['#1e1e2e', '#cdd6f4', '#89b4fa'])
  expect(apply(false)).toEqual(['#fffcf0', '#403e3c', '#205ea6'])
})

it('draws the colours of a theme file as they are, unless the person asked for more contrast', () => {
  const pane = manager.createInitialPane({ focus: false })
  const settings = getDefaultSettings('/home/user')
  const ratio = (change: Partial<typeof settings>, systemPrefersDark: boolean): unknown => {
    applyTerminalAppearance(
      manager,
      { ...settings, ...change },
      systemPrefersDark,
      new Map(),
      'false',
      new Map(),
      new Map()
    )
    return pane.terminal.options.minimumContrastRatio
  }
  // At 1 xterm leaves every colour alone. At the 4.5 it had, eleven of Flexoki Light's sixteen changed.
  expect(ratio({}, false)).toBe(1)
  expect(ratio({}, true)).toBe(1)
  expect(ratio({ terminalThemeLight: 'Of an earlier release' }, false)).toBe(1)
  expect(ratio({ terminalMinimumContrastRatio: 4.5 }, false)).toBe(4.5)
  // A palette that is not a theme file is lifted as before.
  const plugin = 'plugin:acme/neon' as const
  const colors = { background: '#ffffff', foreground: '#eeeeee', red: '#ffcccc' }
  const usesPlugin = {
    terminalThemeLight: plugin,
    terminalPluginPalettes: [{ id: plugin, colors }]
  }
  expect(ratio(usesPlugin, false)).toBe(4.5)
})

it('opens a terminal at 12 pixels until the person picks a size', () => {
  expect(manager.createInitialPane({ focus: false }).terminal.options.fontSize).toBe(12)
  expect(getDefaultSettings('/home/user').terminalFontSize).toBe(12)
})
