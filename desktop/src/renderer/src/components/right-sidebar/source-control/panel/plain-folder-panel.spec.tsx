// @vitest-environment happy-dom
import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { useAppStore } from '@/store'
import { translate } from '@/i18n/i18n'
import type { Repo } from '../../../../../../shared/repository/repo-types'
import type { Worktree } from '../../../../../../shared/worktree/types'
import { getVisibleRightSidebarActivityItems } from '../../activity-bar/right-sidebar-activity-visibility'
import { getDefaultRightSidebarActivityItems } from '../../activity-bar/right-sidebar-default-activity-items'
import { SourceControlPanel } from './panel'

const notes: Repo = {
  id: 'notes',
  path: '/p/notes',
  displayName: 'notes',
  badgeColor: '',
  addedAt: 1,
  kind: 'folder'
}
const folder: Worktree = {
  id: 'notes::/p/notes',
  repoId: 'notes',
  path: '/p/notes',
  displayName: 'notes',
  branch: '',
  head: '',
  isBare: false,
  isMainWorktree: true,
  comment: '',
  linkedIssue: null,
  linkedPR: null,
  linkedLinearIssue: null,
  isArchived: false,
  isUnread: false,
  isPinned: false,
  sortOrder: 0,
  lastActivityAt: 0
}

afterEach(() => {
  cleanup()
  useAppStore.setState(useAppStore.getInitialState(), true)
  vi.unstubAllGlobals()
})

it('keeps the source control tab for a plain folder, and no other Git tab', () => {
  const items = getDefaultRightSidebarActivityItems({
    t: translate,
    explorerShortcut: '',
    sourceControlShortcut: '',
    checksShortcut: '',
    portsShortcut: ''
  })
  const seen = (isFolder: boolean): string[] =>
    getVisibleRightSidebarActivityItems(items, {
      isFolder,
      isFolderWorkspace: false,
      hasRemoteHost: false,
      isBot: false
    }).map((item) => item.id)
  expect(seen(true)).toContain('source-control')
  expect(seen(true)).not.toContain('checks')
  expect(seen(false)).toContain('source-control')
})

it('says in the panel why a plain folder has no changes, without asking Git', () => {
  const asked = vi.fn(async () => ({}))
  vi.stubGlobal('api', { git: new Proxy({}, { get: () => asked }) })
  useAppStore.setState({
    repos: [notes],
    activeRepoId: 'notes',
    worktreesByRepo: { notes: [folder] },
    activeWorktreeId: folder.id
  })
  render(<SourceControlPanel />)
  expect(
    screen.getByText('This folder is not a Git repository, so there are no changes to see.')
  ).toBeTruthy()
  expect(asked).not.toHaveBeenCalled()
})
