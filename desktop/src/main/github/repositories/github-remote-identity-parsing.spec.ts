import { describe, expect, it } from 'vitest'
import {
  gitHubSshConfigHostAlias,
  parseGitHubOwnerRepo,
  parseGitHubOwnerRepoWithResolvedSshHostname,
  parseGitHubRemoteIdentity
} from './github-remote-identity-parsing'

describe('parseGitHubOwnerRepo', () => {
  it('reads a Teleport git remote as the GitHub repository it names', () => {
    expect(parseGitHubOwnerRepo('teleport://github.com/gravitational/teleport.git')).toEqual({
      owner: 'gravitational',
      repo: 'teleport'
    })
  })

  it('parses SCP-style GitHub SSH remotes with leading or trailing slashes', () => {
    expect(parseGitHubOwnerRepo('git@github.com:/murcottapp/murcott.git')).toEqual({
      owner: 'murcottapp',
      repo: 'murcott'
    })
    expect(parseGitHubOwnerRepo('git@github.com:murcottapp/murcott/')).toEqual({
      owner: 'murcottapp',
      repo: 'murcott'
    })
    expect(parseGitHubOwnerRepo('git@github.com:/murcottapp/murcott.git/')).toEqual({
      owner: 'murcottapp',
      repo: 'murcott'
    })
  })

  it('preserves SSH host alias expansion for SCP-style remotes with a leading slash', () => {
    const remote = 'git@github-work:/murcottapp/murcott.git'
    expect(parseGitHubRemoteIdentity(remote)).toEqual({
      host: 'github-work',
      owner: 'murcottapp',
      repo: 'murcott'
    })
    expect(gitHubSshConfigHostAlias(remote)).toBe('github-work')
    expect(parseGitHubOwnerRepoWithResolvedSshHostname(remote, 'github.com')).toEqual({
      owner: 'murcottapp',
      repo: 'murcott'
    })
  })

  it('rejects SCP-style remotes with nested paths or empty repo names', () => {
    expect(parseGitHubRemoteIdentity('git@github.com:group/sub/repo.git')).toBeNull()
    expect(parseGitHubRemoteIdentity('git@github.com:murcottapp/.git')).toBeNull()
  })
})
