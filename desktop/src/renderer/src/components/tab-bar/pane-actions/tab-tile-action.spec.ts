import { expect, it } from 'vitest'
import { tabTileAction } from './tab-tile-action'

const a = { id: 'a', activeTabId: 'shell', tabOrder: ['shell'] }
const b = { id: 'b', activeTabId: 'review', tabOrder: ['review'] }

it('tiles an existing tab, then offers a way back when it is alone', () => {
  const both = { ...a, activeTabId: 'review', tabOrder: ['shell', 'review'] }
  expect(tabTileAction([both], 'a', 'review')).toEqual({ kind: 'right' })
  expect(tabTileAction([a, b], 'b', 'review')).toEqual({ kind: 'join', target: 'a' })
})

it('ignores a stale click after another tab in the same group became active', () => {
  const both = { ...a, tabOrder: ['shell', 'review'] }
  expect(tabTileAction([both], 'a', 'review')).toBeNull()
  expect(tabTileAction([both], 'a', 'shell')).toEqual({ kind: 'right' })
  expect(tabTileAction([{ ...both, activeTabId: null }], 'a', 'shell')).toBeNull()
})

it('does not guess a destination or move a tab that changed groups', () => {
  expect(tabTileAction([a], 'a', 'shell')).toBeNull()
  expect(tabTileAction([a, b], 'a', 'review')).toBeNull()
  expect(tabTileAction([a, b, { ...a, id: 'c' }], 'b', 'review')).toBeNull()
  expect(tabTileAction([a, { ...b, tabOrder: [] }], 'a', 'shell')).toBeNull()
  expect(tabTileAction(undefined, 'a', 'review')).toBeNull()
})
