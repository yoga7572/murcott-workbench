import { describe, expect, it } from 'vitest'
import { stripInheritedAgentSessionEnv } from './parent-agent-session-env'

describe('stripInheritedAgentSessionEnv host credential boundary', () => {
  it('strips inherited Murcott host integration tokens on POSIX and Windows (case-insensitively)', () => {
    const posixEnv: NodeJS.ProcessEnv = {
      PATH: '/usr/bin',
      MURCOTT_AZURE_DEVOPS_API_BASE_URL: 'https://tfs.example',
      MURCOTT_AZURE_DEVOPS_TOKEN: 'secret-1',
      MURCOTT_AZURE_DEVOPS_PAT: 'secret-2',
      MURCOTT_AZURE_DEVOPS_ACCESS_TOKEN: 'secret-3',
      MURCOTT_GITEA_TOKEN: 'secret-4',
      MURCOTT_BITBUCKET_ACCESS_TOKEN: 'secret-5',
      MURCOTT_BITBUCKET_API_TOKEN: 'secret-6'
    }
    stripInheritedAgentSessionEnv(posixEnv, { platform: 'linux' })
    expect(posixEnv).toEqual({
      PATH: '/usr/bin',
      MURCOTT_AZURE_DEVOPS_API_BASE_URL: 'https://tfs.example'
    })

    const winEnv: NodeJS.ProcessEnv = {
      PATH: 'C:\\Windows',
      murcott_azure_devops_token: 'secret-1',
      Murcott_Azure_Devops_Pat: 'secret-2',
      MURCOTT_AZURE_DEVOPS_ACCESS_TOKEN: 'secret-3',
      Murcott_Gitea_Token: 'secret-4',
      murcott_bitbucket_access_token: 'secret-5',
      murcott_bitbucket_api_token: 'secret-6'
    }
    stripInheritedAgentSessionEnv(winEnv, { platform: 'win32' })
    expect(winEnv).toEqual({ PATH: 'C:\\Windows' })
  })

  it('preserves an explicit launchEnv override if deliberately provided', () => {
    const env: NodeJS.ProcessEnv = { MURCOTT_AZURE_DEVOPS_TOKEN: 'inherited-secret' }
    stripInheritedAgentSessionEnv(env, {
      platform: 'linux',
      launchEnv: { MURCOTT_AZURE_DEVOPS_TOKEN: 'explicit-value' }
    })
    expect(env).toEqual({ MURCOTT_AZURE_DEVOPS_TOKEN: 'explicit-value' })
  })
})
