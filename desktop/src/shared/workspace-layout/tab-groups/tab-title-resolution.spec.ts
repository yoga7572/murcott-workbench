import { describe, expect, it } from 'vitest'
import { resolvePaneHeaderTitle } from '../../agent-status/presentation/pane-header-title'
import {
  applyPlainShellDisambiguation,
  disambiguatePlainShellTabTitles,
  resolveTerminalTabTitle,
  resolveUnifiedTabLabel,
  type PlainShellDisambiguationTab
} from './tab-title-resolution'

const MURCOTT_WORKTREE = 'repo-1::/Users/dev/code/murcott'
const FOLDER_WORKSPACE =
  'repo-1::/Users/dev/demo/web::workspace:11111111-1111-4111-8111-111111111111'
const WINDOWS_WORKTREE = 'repo-1::C:\\Users\\dev\\murcott'

describe('tab-title-resolution', () => {
  it('matches the focused pane header folder name for plain shell tabs', () => {
    const cases = [
      {
        title: 'Terminal 2',
        defaultTitle: 'Terminal 2',
        folder: '/Users/dev/code/murcott',
        expected: 'murcott'
      },
      {
        title: 'Terminal 1',
        defaultTitle: 'Terminal 1',
        folder: '/Users/dev/code/murcott',
        expected: 'murcott'
      },
      {
        title: 'zsh',
        defaultTitle: 'Terminal 2',
        folder: '/Users/dev/code/murcott',
        expected: 'murcott'
      },
      {
        title: '-zsh',
        defaultTitle: 'Terminal 2',
        folder: '/Users/dev/code/murcott',
        expected: 'murcott'
      },
      {
        title: '/bin/bash',
        defaultTitle: 'Terminal 2',
        folder: '/Users/dev/code/murcott',
        expected: 'murcott'
      },
      {
        title: 'pwsh.exe',
        defaultTitle: 'Terminal 2',
        folder: '/Users/dev/code/murcott',
        expected: 'murcott'
      },
      {
        title: 'MINGW64:/c/Users/dev/murcott',
        defaultTitle: 'Terminal 2',
        folder: '/Users/dev/code/murcott',
        expected: 'murcott'
      },
      {
        title: '',
        defaultTitle: 'Terminal 2',
        folder: '/Users/dev/code/murcott',
        expected: 'murcott'
      }
    ]

    for (const c of cases) {
      const paneHeader = resolvePaneHeaderTitle({
        oscTitle: c.title,
        defaultTitle: c.defaultTitle,
        folderPath: c.folder
      }).title
      const tabTitle = resolveTerminalTabTitle(
        {
          title: c.title,
          defaultTitle: c.defaultTitle,
          worktreeId: MURCOTT_WORKTREE
        },
        true,
        c.defaultTitle
      )
      expect(paneHeader).toBe(c.expected)
      expect(tabTitle).toBe(paneHeader)
    }
  })

  it('prefers startupCwd over worktree path and handles folder workspaces and Windows paths', () => {
    expect(
      resolveTerminalTabTitle(
        {
          title: 'Terminal 2',
          defaultTitle: 'Terminal 2',
          worktreeId: MURCOTT_WORKTREE,
          startupCwd: '/Users/dev/code/murcott/apps/desktop'
        },
        true
      )
    ).toBe('desktop')

    expect(
      resolveTerminalTabTitle(
        {
          title: 'Terminal 1',
          defaultTitle: 'Terminal 1',
          worktreeId: FOLDER_WORKSPACE
        },
        true
      )
    ).toBe('web')

    expect(
      resolveTerminalTabTitle(
        {
          title: 'Terminal 1',
          defaultTitle: 'Terminal 1',
          worktreeId: WINDOWS_WORKTREE
        },
        true
      )
    ).toBe('murcott')
  })

  it('keeps user renames, quick commands, agent titles, and meaningful shell titles winning', () => {
    expect(
      resolveTerminalTabTitle(
        {
          title: 'Terminal 2',
          defaultTitle: 'Terminal 2',
          customTitle: 'Backend',
          quickCommandLabel: 'Dev Server',
          aiVaultTitle: {
            title: 'Session Name',
            kind: 'named',
            agent: 'claude',
            sessionId: 'sess-1'
          },
          generatedTitle: 'Generated Name',
          worktreeId: MURCOTT_WORKTREE
        },
        true
      )
    ).toBe('Backend')

    // Even an explicit user rename to "Terminal 2" is preserved.
    expect(
      resolveTerminalTabTitle(
        {
          title: 'Terminal 2',
          defaultTitle: 'Terminal 2',
          customTitle: 'Terminal 2',
          worktreeId: MURCOTT_WORKTREE
        },
        true
      )
    ).toBe('Terminal 2')

    expect(
      resolveTerminalTabTitle(
        {
          title: 'Terminal 2',
          defaultTitle: 'Terminal 2',
          quickCommandLabel: 'Dev Server',
          worktreeId: MURCOTT_WORKTREE
        },
        true
      )
    ).toBe('Dev Server')

    expect(
      resolveTerminalTabTitle(
        {
          title: 'Terminal 2',
          defaultTitle: 'Terminal 2',
          aiVaultTitle: {
            title: 'Fix git fetch lock',
            kind: 'named',
            agent: 'claude',
            sessionId: 'sess-2'
          },
          quickCommandLabel: 'Dev Server',
          worktreeId: MURCOTT_WORKTREE
        },
        true
      )
    ).toBe('Fix git fetch lock')

    expect(
      resolveTerminalTabTitle(
        {
          title: 'Terminal 2',
          defaultTitle: 'Terminal 2',
          generatedTitle: 'Investigate CI failure',
          worktreeId: MURCOTT_WORKTREE
        },
        true
      )
    ).toBe('Investigate CI failure')

    // Generated titles disabled -> plain shell falls back to folder name.
    expect(
      resolveTerminalTabTitle(
        {
          title: 'Terminal 2',
          defaultTitle: 'Terminal 2',
          generatedTitle: 'Investigate CI failure',
          worktreeId: MURCOTT_WORKTREE
        },
        false
      )
    ).toBe('murcott')

    // Meaningful shell title wins over folder name.
    expect(
      resolveTerminalTabTitle(
        {
          title: 'pnpm dev',
          defaultTitle: 'Terminal 2',
          worktreeId: MURCOTT_WORKTREE
        },
        true
      )
    ).toBe('pnpm dev')

    // Live agent OSC title keeps its raw leading decoration for tab agent/activity hooks.
    expect(
      resolveTerminalTabTitle(
        {
          title: '⠂ Fix git fetch maintenance lock',
          defaultTitle: 'Terminal 1',
          worktreeId: MURCOTT_WORKTREE
        },
        true
      )
    ).toBe('⠂ Fix git fetch maintenance lock')

    // Bare agent status glyph is not replaced by folder name.
    expect(
      resolveTerminalTabTitle(
        {
          title: '✳',
          defaultTitle: 'Terminal 1',
          worktreeId: MURCOTT_WORKTREE
        },
        true
      )
    ).toBe('✳')

    // A tab launched for an agent is not a plain shell tab.
    expect(
      resolveTerminalTabTitle(
        {
          title: 'Terminal 1',
          defaultTitle: 'Terminal 1',
          launchAgent: 'claude',
          worktreeId: MURCOTT_WORKTREE
        },
        true
      )
    ).toBe('Terminal 1')
  })

  it('restores saved plain-shell tabs to their folder name while keeping saved custom and shell titles', () => {
    expect(
      resolveTerminalTabTitle(
        {
          title: 'Terminal 2',
          defaultTitle: 'Terminal 2',
          customTitle: null,
          worktreeId: MURCOTT_WORKTREE
        },
        false
      )
    ).toBe('murcott')

    expect(
      resolveTerminalTabTitle(
        {
          title: 'pnpm dev',
          defaultTitle: 'Terminal 2',
          customTitle: null,
          worktreeId: MURCOTT_WORKTREE
        },
        false
      )
    ).toBe('pnpm dev')

    expect(
      resolveTerminalTabTitle(
        {
          title: 'Terminal 2',
          defaultTitle: 'Terminal 2',
          customTitle: 'Logs',
          worktreeId: MURCOTT_WORKTREE
        },
        false
      )
    ).toBe('Logs')
  })

  it('falls back to live title or caller fallback when no folder path is available', () => {
    expect(
      resolveTerminalTabTitle(
        {
          title: 'Terminal 2',
          defaultTitle: 'Terminal 2',
          worktreeId: 'wt-without-path'
        },
        true,
        'Terminal'
      )
    ).toBe('Terminal 2')

    expect(
      resolveTerminalTabTitle(
        {
          title: '',
          defaultTitle: 'Terminal 2'
        },
        true,
        'Terminal'
      )
    ).toBe('Terminal')
  })

  it('applies folder fallback to terminal unified tabs only, never editor or browser tabs', () => {
    expect(
      resolveUnifiedTabLabel(
        {
          contentType: 'terminal',
          label: 'Terminal 2',
          customLabel: null,
          worktreeId: MURCOTT_WORKTREE
        },
        true
      )
    ).toBe('murcott')

    expect(
      resolveUnifiedTabLabel(
        {
          contentType: 'editor',
          label: 'zsh',
          customLabel: null,
          worktreeId: MURCOTT_WORKTREE
        },
        true
      )
    ).toBe('zsh')

    expect(
      resolveUnifiedTabLabel(
        {
          contentType: 'browser',
          label: 'Terminal 1',
          customLabel: null,
          worktreeId: MURCOTT_WORKTREE
        },
        true
      )
    ).toBe('Terminal 1')
  })

  describe('disambiguatePlainShellTabTitles', () => {
    const shellTab = (
      id: string,
      createdAt: number,
      extra: Partial<PlainShellDisambiguationTab> = {}
    ): PlainShellDisambiguationTab => ({
      id,
      createdAt,
      title: extra.defaultTitle ?? 'Terminal 1',
      defaultTitle: 'Terminal 1',
      customTitle: null,
      worktreeId: MURCOTT_WORKTREE,
      ...extra
    })

    const labelsOf = (tabs: readonly PlainShellDisambiguationTab[], enabled = true) =>
      Object.fromEntries(
        Array.from(disambiguatePlainShellTabTitles(tabs, enabled), ([id, entry]) => [
          id,
          entry.label
        ])
      )

    it('adds no suffix when only one plain-shell tab uses a folder title', () => {
      const onlyOne = [
        shellTab('t1', 100, { defaultTitle: 'Terminal 2' }),
        // A user rename or agent tab sharing the word "murcott" is not a plain-shell fallback.
        shellTab('t2', 200, { defaultTitle: 'Terminal 3', customTitle: 'murcott' }),
        shellTab('t3', 300, { defaultTitle: 'Terminal 4', title: 'pnpm dev' })
      ]
      expect(disambiguatePlainShellTabTitles(onlyOne, true).size).toBe(0)
    })

    it('numbers colliding plain-shell tabs stably across reorder, close, and sibling commands', () => {
      const t1 = shellTab('t1', 100, { defaultTitle: 'Terminal 1' })
      const t2 = shellTab('t2', 200, { defaultTitle: 'Terminal 2' })
      const t3 = shellTab('t3', 300, { defaultTitle: 'Terminal 3' })

      expect(labelsOf([t1, t2, t3])).toEqual({
        t1: 'murcott',
        t2: 'murcott · 2',
        t3: 'murcott · 3'
      })

      // Reordering tabs in the strip keeps every label unchanged.
      expect(labelsOf([t3, t1, t2])).toEqual({
        t1: 'murcott',
        t2: 'murcott · 2',
        t3: 'murcott · 3'
      })

      // Closing the middle tab does not renumber t3.
      expect(labelsOf([t1, t3])).toEqual({
        t1: 'murcott',
        t3: 'murcott · 3'
      })

      // Closing the first tab does not renumber t2 or t3.
      expect(labelsOf([t2, t3])).toEqual({
        t2: 'murcott · 2',
        t3: 'murcott · 3'
      })

      // Running a command in t2 leaves t1 and t3 untouched.
      const t2Running = { ...t2, title: 'pnpm dev' }
      expect(labelsOf([t1, t2Running, t3])).toEqual({
        t1: 'murcott',
        t3: 'murcott · 3'
      })

      // Closing down to a single plain-shell tab drops the suffix completely.
      expect(disambiguatePlainShellTabTitles([t3], true).size).toBe(0)
    })

    it('keeps different folders separate and falls back to creation order when defaultTitle is absent', () => {
      const murcott1 = shellTab('a', 100, { defaultTitle: undefined, title: 'zsh' })
      const murcott2 = shellTab('b', 200, { defaultTitle: undefined, title: 'zsh' })
      const webOnly = shellTab('c', 300, {
        defaultTitle: 'Terminal 3',
        startupCwd: '/Users/dev/code/murcott/apps/web'
      })

      // Even when passed out of creation order, createdAt decides 1 vs 2.
      expect(labelsOf([murcott2, webOnly, murcott1])).toEqual({
        a: 'murcott',
        b: 'murcott · 2'
      })
    })

    it('preserves disambiguation across live bare-shell titles and drops it on meaningful commands', () => {
      const t1 = shellTab('t1', 100, { defaultTitle: 'Terminal 1' })
      const t2 = shellTab('t2', 200, { defaultTitle: 'Terminal 2' })
      const disambiguated = disambiguatePlainShellTabTitles([t1, t2], true).get('t2')
      expect(disambiguated).toEqual({ label: 'murcott · 2', baseTitle: 'murcott' })

      for (const liveTitle of ['zsh', '-bash', 'pwsh.exe', 'MINGW64:/c/Users/dev/murcott', '']) {
        expect(
          applyPlainShellDisambiguation({ ...t2, title: liveTitle }, true, disambiguated)
        ).toBe('murcott · 2')
      }

      // Meaningful command overrides the suffix; returning to a bare shell restores it.
      expect(applyPlainShellDisambiguation({ ...t2, title: 'pnpm dev' }, true, disambiguated)).toBe(
        'pnpm dev'
      )
      expect(applyPlainShellDisambiguation({ ...t2, title: 'zsh' }, true, disambiguated)).toBe(
        'murcott · 2'
      )

      // Custom rename or agent title wins over disambiguation.
      expect(
        applyPlainShellDisambiguation(
          { ...t2, title: 'zsh', customTitle: 'backend' },
          true,
          disambiguated
        )
      ).toBe('backend')
      expect(
        applyPlainShellDisambiguation(
          { ...t2, title: 'Claude Code', customTitle: null },
          true,
          disambiguated
        )
      ).toBe('Claude Code')
    })
  })
})
