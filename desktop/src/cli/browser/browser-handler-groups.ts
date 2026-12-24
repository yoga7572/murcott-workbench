import { MURCOTT_BROWSER_CLI_COMMAND_KEYS } from '../../shared/browser/automation/murcott-browser-cli-commands'
import type { HandlerGroup } from '../dispatch/handler-group-manifest'

export const BROWSER_HANDLER_GROUPS: readonly HandlerGroup[] = [
  {
    name: 'browser-extension',
    keys: MURCOTT_BROWSER_CLI_COMMAND_KEYS['browser-extension'],
    load: async () => (await import('./browser-extension.js')).BROWSER_EXTENSION_HANDLERS
  },
  {
    name: 'browser-identity',
    keys: MURCOTT_BROWSER_CLI_COMMAND_KEYS['browser-identity'],
    load: async () => (await import('./browser-identity.js')).BROWSER_IDENTITY_HANDLERS
  },
  {
    name: 'browser-nav',
    keys: MURCOTT_BROWSER_CLI_COMMAND_KEYS['browser-nav'],
    load: async () => (await import('./browser-nav.js')).BROWSER_NAV_HANDLERS
  },
  {
    name: 'browser-interact',
    keys: MURCOTT_BROWSER_CLI_COMMAND_KEYS['browser-interact'],
    load: async () => (await import('./browser-interact.js')).BROWSER_INTERACT_HANDLERS
  },
  {
    name: 'browser-tab',
    keys: MURCOTT_BROWSER_CLI_COMMAND_KEYS['browser-tab'],
    load: async () => (await import('./browser-tab.js')).BROWSER_TAB_HANDLERS
  },
  {
    name: 'browser-profile',
    keys: MURCOTT_BROWSER_CLI_COMMAND_KEYS['browser-profile'],
    load: async () => (await import('./browser-profile.js')).BROWSER_PROFILE_HANDLERS
  },
  {
    name: 'browser-cookie',
    keys: MURCOTT_BROWSER_CLI_COMMAND_KEYS['browser-cookie'],
    load: async () => (await import('./browser-cookie.js')).BROWSER_COOKIE_HANDLERS
  },
  {
    name: 'browser-capture',
    keys: MURCOTT_BROWSER_CLI_COMMAND_KEYS['browser-capture'],
    load: async () => (await import('./browser-capture.js')).BROWSER_CAPTURE_HANDLERS
  },
  {
    name: 'browser-env',
    keys: MURCOTT_BROWSER_CLI_COMMAND_KEYS['browser-env'],
    load: async () => (await import('./browser-env.js')).BROWSER_ENV_HANDLERS
  },
  {
    name: 'browser-storage',
    keys: MURCOTT_BROWSER_CLI_COMMAND_KEYS['browser-storage'],
    load: async () => (await import('./browser-storage.js')).BROWSER_STORAGE_HANDLERS
  }
]
