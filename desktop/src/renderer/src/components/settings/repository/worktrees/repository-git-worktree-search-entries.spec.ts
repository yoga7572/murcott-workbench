import { expect, it } from 'vitest'
import type { Repo } from '../../../../../../shared/repository/repo-types'
import {
  getRepositoryGitWorktreeSearchEntries,
  getRepositoryGitWorktreeSearchMetadata
} from './repository-git-worktree-search-entries'

it('keeps supported worktree settings searchable without advertising sparse presets', () => {
  const repo: Repo = {
    id: 'harbor',
    displayName: 'Harbor',
    path: '/harbor',
    badgeColor: '#000000',
    addedAt: 0
  }
  const metadata = getRepositoryGitWorktreeSearchMetadata(repo)
  const entries = getRepositoryGitWorktreeSearchEntries(repo)
  expect(metadata.sparsePresets).toEqual([])
  expect(metadata.sharedPaths).toHaveLength(1)
  expect(entries).toEqual([...metadata.identity, ...metadata.sharedPaths])
  expect(entries.map((entry) => entry.title)).not.toContain('Sparse checkout presets')
})
