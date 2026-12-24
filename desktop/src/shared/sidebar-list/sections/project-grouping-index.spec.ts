import { describe, expect, it } from 'vitest'
import {
  getProjectCheckoutKey,
  getProjectGroupingSettings,
  type ProjectGroupingSettings
} from '../../project/grouping/project-grouping-settings'
import {
  buildProjectGroupingIndex,
  getProjectGroupingForRepo,
  type ProjectSectionSetup
} from './project-grouping-index'

const PROJECT = 'github:acme/murcott'
const FOLDER_PROJECT = 'repo:notes'

function setup(
  repoId: string,
  path: string,
  extra: Partial<ProjectSectionSetup> = {}
): ProjectSectionSetup {
  return {
    id: repoId,
    projectId: PROJECT,
    hostId: 'local',
    repoId,
    path,
    displayName: repoId,
    setupMethod: 'legacy-repo',
    ...extra
  }
}

const cloneA = setup('clone-a', '/Users/me/a/murcott')
const cloneB = setup('clone-b', '/Users/me/b/murcott')
const devbox = setup('devbox', '/home/me/murcott', { hostId: 'ssh:devbox', connectionId: 'devbox' })
const folder = setup('notes', '/Users/me/notes', { projectId: FOLDER_PROJECT, kind: 'folder' })

function groupKeys(
  setups: readonly ProjectSectionSetup[],
  groupingSettings?: ProjectGroupingSettings
): Record<string, string> {
  const model = {
    projects: [
      { id: PROJECT, displayName: 'murcott' },
      { id: FOLDER_PROJECT, displayName: 'notes' }
    ],
    projectHostSetups: setups,
    groupingSettings
  }
  const index = buildProjectGroupingIndex(model)
  const repoMap = new Map(setups.map((entry) => [entry.repoId, { displayName: entry.repoId }]))
  return Object.fromEntries(
    setups.map((entry) => [
      entry.repoId,
      getProjectGroupingForRepo(entry.repoId, repoMap, index).key
    ])
  )
}

const all = [cloneA, cloneB, devbox, folder]

describe('project grouping resolver', () => {
  it('groups checkouts by the viewer mode and per-checkout overrides', () => {
    // Unset keeps today's rule: only the same-host clones split.
    expect(groupKeys(all)).toEqual({
      'clone-a': `project:${PROJECT}::setup:clone-a`,
      'clone-b': `project:${PROJECT}::setup:clone-b`,
      devbox: `project:${PROJECT}`,
      notes: `project:${FOLDER_PROJECT}`
    })
    expect(groupKeys(all, { mode: 'repository' })).toEqual({
      'clone-a': `project:${PROJECT}`,
      'clone-b': `project:${PROJECT}`,
      devbox: `project:${PROJECT}`,
      notes: `project:${FOLDER_PROJECT}`
    })
    expect(groupKeys(all, { mode: 'separate' })).toEqual({
      'clone-a': `project:${PROJECT}::setup:clone-a`,
      'clone-b': `project:${PROJECT}::setup:clone-b`,
      devbox: `project:${PROJECT}::setup:devbox`,
      notes: `project:${FOLDER_PROJECT}`
    })
    const keepCloneASeparate: ProjectGroupingSettings = {
      mode: 'repository',
      overrides: { 'local\0/Users/me/a/murcott': 'separate' }
    }
    expect(groupKeys(all, keepCloneASeparate)).toEqual({
      'clone-a': `project:${PROJECT}::setup:clone-a`,
      'clone-b': `project:${PROJECT}`,
      devbox: `project:${PROJECT}`,
      notes: `project:${FOLDER_PROJECT}`
    })
    // With no mode, an override moves only its own checkout.
    expect(groupKeys(all, { overrides: { 'local\0/Users/me/a/murcott': 'repository' } })).toEqual({
      'clone-a': `project:${PROJECT}`,
      'clone-b': `project:${PROJECT}::setup:clone-b`,
      devbox: `project:${PROJECT}`,
      notes: `project:${FOLDER_PROJECT}`
    })
    // One repo id seen on two hosts splits when either registration's override says so, as in Settings.
    const runtimeTwin = setup('clone-a', '/Users/me/a/murcott', { hostId: 'runtime:mac' })
    expect(groupKeys([cloneA, runtimeTwin], keepCloneASeparate)['clone-a']).toBe(
      `project:${PROJECT}::setup:clone-a`
    )
    // Re-added under a new repo id at the same host and path, the override still applies.
    const readded = setup('clone-a-readded', '/Users/me/a/murcott/')
    expect(groupKeys([readded, cloneB, devbox], keepCloneASeparate)['clone-a-readded']).toBe(
      `project:${PROJECT}::setup:clone-a-readded`
    )
    // Empty override maps normalize to unset so default grouping stays on the unconfigured fast path.
    expect(getProjectGroupingSettings({ projectGroupingOverrides: {} })).toBeUndefined()
    expect(
      getProjectGroupingSettings({
        projectGroupingMode: 'repository',
        projectGroupingOverrides: {}
      })
    ).toEqual({ mode: 'repository', overrides: undefined })
    expect(
      buildProjectGroupingIndex({
        projects: [{ id: PROJECT, displayName: 'murcott' }],
        projectHostSetups: all,
        groupingSettings: { overrides: {} }
      })?.groupingSettings
    ).toBeUndefined()
    expect(
      buildProjectGroupingIndex({
        projects: [{ id: PROJECT, displayName: 'murcott' }],
        projectHostSetups: all,
        groupingSettings: { mode: 'repository', overrides: {} }
      })?.groupingSettings
    ).toEqual({ mode: 'repository', overrides: undefined })
    expect(groupKeys(all, { overrides: {} })).toEqual({
      'clone-a': `project:${PROJECT}::setup:clone-a`,
      'clone-b': `project:${PROJECT}::setup:clone-b`,
      devbox: `project:${PROJECT}`,
      notes: `project:${FOLDER_PROJECT}`
    })
  })

  it('keys checkouts by host and path, keeping Windows and WSL apart', () => {
    expect(getProjectCheckoutKey(cloneA)).toBe('local\0/Users/me/a/murcott')
    expect(getProjectCheckoutKey(devbox)).toBe('ssh:devbox\0/home/me/murcott')
    expect(getProjectCheckoutKey(setup('win', 'C:\\Code\\Murcott'))).toBe('local\0c:/code/murcott')
    expect(getProjectCheckoutKey(setup('wsl', '\\\\wsl$\\Ubuntu\\Code\\Murcott'))).toBe(
      'local\0//wsl/ubuntu/Code/Murcott'
    )
    expect(getProjectCheckoutKey(setup('no-path', ''))).toBe('local\0no-path')
  })
})
