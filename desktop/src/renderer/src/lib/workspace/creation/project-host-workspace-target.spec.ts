import { describe, expect, it } from 'vitest'
import {
  LOCAL_EXECUTION_HOST_ID,
  UNRESOLVED_OWNER_HOST_ID,
  toRuntimeExecutionHostId,
  toSshExecutionHostId,
  type ExecutionHostId
} from '../../../../../shared/execution-host/execution-host'
import { normalizeDefaultWorktreeHostId } from '../../../../../shared/execution-host/default-worktree-host'
import type { Project, ProjectHostSetup } from '../../../../../shared/project/project-types'
import type { Repo } from '../../../../../shared/repository/repo-types'
import { resolveWorkspaceCreationTarget } from './project-host-workspace-target'

const REMOTE_SERVER_HOST = toRuntimeExecutionHostId('devbox-gpu')
const REMOTE_SSH_HOST = toSshExecutionHostId('prod-builder')

function makeRepo(overrides: Partial<Repo> & Pick<Repo, 'id' | 'path'>): Repo {
  return {
    displayName: overrides.id,
    badgeColor: '#666666',
    addedAt: 1,
    ...overrides
  }
}

function makeSetup(
  overrides: Partial<ProjectHostSetup> &
    Pick<ProjectHostSetup, 'id' | 'projectId' | 'hostId' | 'repoId' | 'path'>
): ProjectHostSetup {
  return {
    displayName: overrides.repoId,
    setupState: 'ready',
    setupMethod: 'imported-existing-folder',
    createdAt: 1,
    updatedAt: 1,
    ...overrides
  }
}

describe('normalizeDefaultWorktreeHostId', () => {
  it('canonicalizes valid hosts and rejects non-routable or runtime-owned SSH plumbing', () => {
    expect(normalizeDefaultWorktreeHostId('local')).toBe(LOCAL_EXECUTION_HOST_ID)
    expect(normalizeDefaultWorktreeHostId('runtime:wsl:Ubuntu')).toBe('runtime:wsl%3AUbuntu')
    expect(normalizeDefaultWorktreeHostId('ssh:prod-builder')).toBe(REMOTE_SSH_HOST)
    expect(normalizeDefaultWorktreeHostId(UNRESOLVED_OWNER_HOST_ID)).toBeNull()
    expect(normalizeDefaultWorktreeHostId('ssh:runtime-ssh-ephemeral-1')).toBeNull()
    expect(normalizeDefaultWorktreeHostId('ssh:machine-vm-1')).toBeNull()
    expect(normalizeDefaultWorktreeHostId('garbage')).toBeNull()
    expect(normalizeDefaultWorktreeHostId(null)).toBeNull()
  })
})

describe('resolveWorkspaceCreationTarget', () => {
  const projectMurcott: Project = {
    id: 'github:murcottapp/murcott',
    displayName: 'murcott',
    badgeColor: '#111111',
    sourceRepoIds: ['repo-murcott-local', 'repo-murcott-remote', 'repo-murcott-ssh'],
    createdAt: 1,
    updatedAt: 1
  }
  const projectDocs: Project = {
    id: 'github:murcottapp/docs',
    displayName: 'docs',
    badgeColor: '#222222',
    sourceRepoIds: ['repo-docs-local'],
    createdAt: 1,
    updatedAt: 1
  }

  const localMurcottRepo = makeRepo({
    id: 'repo-murcott-local',
    path: '/Users/dev/murcott',
    executionHostId: LOCAL_EXECUTION_HOST_ID
  })
  const remoteServerMurcottRepo = makeRepo({
    id: 'repo-murcott-remote',
    path: '/home/dev/murcott',
    executionHostId: REMOTE_SERVER_HOST
  })
  const remoteSshMurcottRepo = makeRepo({
    id: 'repo-murcott-ssh',
    path: '/srv/murcott',
    connectionId: 'prod-builder',
    executionHostId: REMOTE_SSH_HOST
  })
  const localDocsRepo = makeRepo({
    id: 'repo-docs-local',
    path: '/Users/dev/docs',
    executionHostId: LOCAL_EXECUTION_HOST_ID
  })

  const projects = [projectMurcott, projectDocs]
  const eligibleRepos = [
    localMurcottRepo,
    remoteServerMurcottRepo,
    remoteSshMurcottRepo,
    localDocsRepo
  ]
  const projectHostSetups = [
    makeSetup({
      id: 'setup-murcott-local',
      projectId: projectMurcott.id,
      hostId: LOCAL_EXECUTION_HOST_ID,
      repoId: localMurcottRepo.id,
      path: localMurcottRepo.path
    }),
    makeSetup({
      id: 'setup-murcott-remote',
      projectId: projectMurcott.id,
      hostId: REMOTE_SERVER_HOST,
      repoId: remoteServerMurcottRepo.id,
      path: remoteServerMurcottRepo.path
    }),
    makeSetup({
      id: 'setup-murcott-ssh',
      projectId: projectMurcott.id,
      hostId: REMOTE_SSH_HOST,
      repoId: remoteSshMurcottRepo.id,
      path: remoteSshMurcottRepo.path
    }),
    makeSetup({
      id: 'setup-docs-local',
      projectId: projectDocs.id,
      hostId: LOCAL_EXECUTION_HOST_ID,
      repoId: localDocsRepo.id,
      path: localDocsRepo.path
    })
  ]
  const actionableHostIds = new Set<ExecutionHostId>([
    LOCAL_EXECUTION_HOST_ID,
    REMOTE_SERVER_HOST,
    REMOTE_SSH_HOST
  ])

  it('retargets an active local repo to the saved default remote host for the same project', () => {
    const result = resolveWorkspaceCreationTarget({
      eligibleRepos,
      projects,
      projectHostSetups,
      activeRepoId: localMurcottRepo.id,
      activeHostId: LOCAL_EXECUTION_HOST_ID,
      focusedHostScope: 'all',
      preferredHostId: REMOTE_SERVER_HOST,
      actionableHostIds
    })

    expect(result.status).toBe('ready')
    if (result.status === 'ready') {
      expect(result.target.hostId).toBe(REMOTE_SERVER_HOST)
      expect(result.target.repoId).toBe(remoteServerMurcottRepo.id)
      expect(result.target.projectHostSetupId).toBe('setup-murcott-remote')
    }
  })

  it('keeps explicit host pins ahead of the saved default host', () => {
    const result = resolveWorkspaceCreationTarget({
      eligibleRepos,
      projects,
      projectHostSetups,
      initialRepoId: localMurcottRepo.id,
      projectId: projectMurcott.id,
      hostId: LOCAL_EXECUTION_HOST_ID,
      projectHostSetupId: 'setup-murcott-local',
      projectHostSetupHostId: LOCAL_EXECUTION_HOST_ID,
      focusedHostScope: 'all',
      preferredHostId: REMOTE_SERVER_HOST,
      actionableHostIds
    })

    expect(result.status).toBe('ready')
    if (result.status === 'ready') {
      expect(result.target.hostId).toBe(LOCAL_EXECUTION_HOST_ID)
      expect(result.target.repoId).toBe(localMurcottRepo.id)
    }
  })

  it('falls back cleanly when the active project is not set up on the saved default host', () => {
    const result = resolveWorkspaceCreationTarget({
      eligibleRepos,
      projects,
      projectHostSetups,
      activeRepoId: localDocsRepo.id,
      activeHostId: LOCAL_EXECUTION_HOST_ID,
      focusedHostScope: 'all',
      preferredHostId: REMOTE_SERVER_HOST,
      actionableHostIds
    })

    expect(result.status).toBe('ready')
    if (result.status === 'ready') {
      expect(result.target.projectId).toBe(projectDocs.id)
      expect(result.target.hostId).toBe(LOCAL_EXECUTION_HOST_ID)
      expect(result.target.repoId).toBe(localDocsRepo.id)
    }
  })

  it('selects a repo on the saved default host when no active repo is set', () => {
    const result = resolveWorkspaceCreationTarget({
      eligibleRepos,
      projects,
      projectHostSetups,
      activeRepoId: null,
      focusedHostScope: 'all',
      preferredHostId: REMOTE_SSH_HOST,
      actionableHostIds
    })

    expect(result.status).toBe('ready')
    if (result.status === 'ready') {
      expect(result.target.hostId).toBe(REMOTE_SSH_HOST)
      expect(result.target.repoId).toBe(remoteSshMurcottRepo.id)
    }
  })

  it('preserves activeHostId in Automatic mode when local and remote hosts share a repo id', () => {
    const sharedLocal = makeRepo({
      id: 'shared-repo-id',
      path: '/Users/dev/murcott',
      executionHostId: LOCAL_EXECUTION_HOST_ID
    })
    const sharedRemote = makeRepo({
      id: 'shared-repo-id',
      path: '/home/dev/murcott',
      executionHostId: REMOTE_SERVER_HOST
    })
    const sharedSetups = [
      makeSetup({
        id: 'shared-local-setup',
        projectId: projectMurcott.id,
        hostId: LOCAL_EXECUTION_HOST_ID,
        repoId: 'shared-repo-id',
        path: sharedLocal.path
      }),
      makeSetup({
        id: 'shared-remote-setup',
        projectId: projectMurcott.id,
        hostId: REMOTE_SERVER_HOST,
        repoId: 'shared-repo-id',
        path: sharedRemote.path
      })
    ]

    const result = resolveWorkspaceCreationTarget({
      eligibleRepos: [sharedLocal, sharedRemote],
      projects: [projectMurcott],
      projectHostSetups: sharedSetups,
      activeRepoId: 'shared-repo-id',
      activeHostId: REMOTE_SERVER_HOST,
      focusedHostScope: 'all',
      preferredHostId: null,
      actionableHostIds
    })

    expect(result.status).toBe('ready')
    if (result.status === 'ready') {
      expect(result.target.hostId).toBe(REMOTE_SERVER_HOST)
      expect(result.target.projectHostSetupId).toBe('shared-remote-setup')
    }
  })

  it('keeps preferredHostId ahead of activeHostId when draftRepoId is shared across hosts', () => {
    const sharedLocal = makeRepo({
      id: 'shared-repo-id',
      path: '/Users/dev/murcott',
      executionHostId: LOCAL_EXECUTION_HOST_ID
    })
    const sharedRemote = makeRepo({
      id: 'shared-repo-id',
      path: '/home/dev/murcott',
      executionHostId: REMOTE_SERVER_HOST
    })
    const sharedSetups = [
      makeSetup({
        id: 'shared-local-setup',
        projectId: projectMurcott.id,
        hostId: LOCAL_EXECUTION_HOST_ID,
        repoId: 'shared-repo-id',
        path: sharedLocal.path
      }),
      makeSetup({
        id: 'shared-remote-setup',
        projectId: projectMurcott.id,
        hostId: REMOTE_SERVER_HOST,
        repoId: 'shared-repo-id',
        path: sharedRemote.path
      })
    ]

    const result = resolveWorkspaceCreationTarget({
      eligibleRepos: [sharedLocal, sharedRemote],
      projects: [projectMurcott],
      projectHostSetups: sharedSetups,
      draftRepoId: 'shared-repo-id',
      activeHostId: LOCAL_EXECUTION_HOST_ID,
      focusedHostScope: 'all',
      preferredHostId: REMOTE_SERVER_HOST,
      actionableHostIds
    })

    expect(result.status).toBe('ready')
    if (result.status === 'ready') {
      expect(result.target.hostId).toBe(REMOTE_SERVER_HOST)
      expect(result.target.projectHostSetupId).toBe('shared-remote-setup')
    }

    // When the preferred host is unreachable, the reachable copy of the same shared repo id must still win.
    const fallbackResult = resolveWorkspaceCreationTarget({
      eligibleRepos: [sharedLocal, sharedRemote],
      projects: [projectMurcott],
      projectHostSetups: sharedSetups,
      draftRepoId: 'shared-repo-id',
      activeHostId: LOCAL_EXECUTION_HOST_ID,
      focusedHostScope: 'all',
      preferredHostId: REMOTE_SERVER_HOST,
      actionableHostIds: new Set<ExecutionHostId>([LOCAL_EXECUTION_HOST_ID])
    })

    expect(fallbackResult.status).toBe('ready')
    if (fallbackResult.status === 'ready') {
      expect(fallbackResult.target.hostId).toBe(LOCAL_EXECUTION_HOST_ID)
      expect(fallbackResult.target.projectHostSetupId).toBe('shared-local-setup')
    }
  })
})
