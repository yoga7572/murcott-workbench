import {
  KEYBINDING_DEFINITIONS,
  agentTabActionId
} from '../../../../../shared/keybindings/definitions'
import type {
  KeybindingActionId,
  KeybindingDefinition
} from '../../../../../shared/keybindings/types'
import { normalizeDisabledTuiAgents } from '../../../../../shared/agent-launch/catalog/tui-agent-selection'
import type { TuiAgent } from '../../../../../shared/agent-launch/catalog/tui-agent'
import { localizeKeybindingDefinition } from './keybinding-title-copy'
import { isBuilt } from '../../../../../shared/murcott/unbuilt-entries'

export type ShortcutGroup = {
  title: string
  items: KeybindingDefinition[]
}

export const EMPTY_DISABLED_TUI_AGENTS: readonly TuiAgent[] = []

export function disabledAgentTabActionIds(
  disabledTuiAgents: readonly TuiAgent[]
): KeybindingActionId[] {
  return normalizeDisabledTuiAgents(disabledTuiAgents).map((agent) => agentTabActionId(agent))
}

const BROWSER_ACTION_IDS = KEYBINDING_DEFINITIONS.map((definition) => definition.id).filter(
  (id) => id.startsWith('browser.') || id.startsWith('tab.newBrowser')
)
const BOT_ITEM_ACTION_IDS = KEYBINDING_DEFINITIONS.map((definition) => definition.id).filter((id) =>
  id.startsWith('botItem.')
)

/** Shortcuts that lead to a page, a panel or a function that is not there yet. */
export function unbuiltShortcutActionIds(): KeybindingActionId[] {
  return [
    ...(isBuilt('page.tasks') ? [] : (['view.tasks'] as const)),
    ...(isBuilt('page.plugins') ? [] : (['view.plugins'] as const)),
    ...(isBuilt('panel.checks') ? [] : (['sidebar.checks.toggle'] as const)),
    ...(isBuilt('panel.ports') ? [] : (['sidebar.ports.toggle'] as const)),
    ...(isBuilt('workspace.lineage') ? [] : (['sidebar.childWorkspaces.toggle'] as const)),
    ...(isBuilt('settings.voice') ? [] : (['voice.dictation'] as const)),
    ...(isBuilt('browser.tabs') ? [] : BROWSER_ACTION_IDS),
    ...(isBuilt('bots.items') ? [] : BOT_ITEM_ACTION_IDS)
  ]
}

export function groupDefinitions(
  disabledTuiAgents: readonly TuiAgent[],
  additionalDefinitions: readonly KeybindingDefinition[] = [],
  inactiveActionIds: readonly KeybindingActionId[] = []
): ShortcutGroup[] {
  // Hide bindings that cannot fire: disabled agents' launches and inactive actions.
  const hiddenAgentActionIds = new Set<KeybindingActionId>([
    ...disabledAgentTabActionIds(disabledTuiAgents),
    ...inactiveActionIds
  ])
  const groups = new Map<string, KeybindingDefinition[]>()
  for (const definition of [...KEYBINDING_DEFINITIONS, ...additionalDefinitions]) {
    if (hiddenAgentActionIds.has(definition.id)) {
      continue
    }
    const localized = localizeKeybindingDefinition(definition)
    groups.set(localized.group, [...(groups.get(localized.group) ?? []), localized])
  }
  return Array.from(groups.entries()).map(([title, items]) => ({ title, items }))
}
