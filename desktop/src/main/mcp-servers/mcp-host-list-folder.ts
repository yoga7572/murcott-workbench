import { join } from 'node:path'
import { getProfileUserDataPath } from '../murcott-profiles/profile-storage-paths'

/** `<userData>/mcp-servers`; the host's MCP list is `.murcott-shell/bot-tools.json` inside, as in a bot's home. */
export const mcpHostListFolder = (): string => join(getProfileUserDataPath(), 'mcp-servers')
