import { describe, expect, it } from 'vitest'
import { getInheritedAgentSessionStampEnvKeysToDelete } from './pi-agent'

const EXPECTED_HOST_CREDENTIAL_KEYS = [
  'MURCOTT_AZURE_DEVOPS_TOKEN',
  'MURCOTT_AZURE_DEVOPS_PAT',
  'MURCOTT_AZURE_DEVOPS_ACCESS_TOKEN',
  'MURCOTT_GITEA_TOKEN',
  'MURCOTT_BITBUCKET_ACCESS_TOKEN',
  'MURCOTT_BITBUCKET_API_TOKEN'
] as const

describe('getInheritedAgentSessionStampEnvKeysToDelete', () => {
  it('includes all Murcott host credential keys unless overridden in spawnEnv', () => {
    const defaultDeletions = getInheritedAgentSessionStampEnvKeysToDelete(undefined)
    for (const key of EXPECTED_HOST_CREDENTIAL_KEYS) {
      expect(defaultDeletions).toContain(key)
    }

    const withOverride = getInheritedAgentSessionStampEnvKeysToDelete({
      MURCOTT_AZURE_DEVOPS_TOKEN: 'explicit-value'
    })
    expect(withOverride).not.toContain('MURCOTT_AZURE_DEVOPS_TOKEN')
    expect(withOverride).toContain('MURCOTT_AZURE_DEVOPS_PAT')
    expect(withOverride).toContain('MURCOTT_GITEA_TOKEN')
  })
})
