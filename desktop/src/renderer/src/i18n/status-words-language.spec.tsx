// @vitest-environment happy-dom
// The words for a state in the left column are never English for a person who reads another language: not
// before the saved language has arrived, and not after it, when a card was first drawn too early.
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { act, cleanup, render, waitFor } from '@testing-library/react'
import type { ReactNode } from 'react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { TooltipProvider } from '@/components/ui/tooltip'
import { BotAvatarStatusBadge } from '@/components/bots/bot-avatar-status-badge'
import { AgentStateDot } from '@/components/agent/status/AgentStateDot'
import { DoneHeader } from '@/components/sidebar/threads/ThreadCard'
import { WorktreeCardStatusSlot } from '@/components/sidebar/workspace-card/surface/WorktreeCardStatusSlot'
import { WorktreeParentPickerRow } from '@/components/sidebar/workspace-actions/parenting/WorktreeParentPickerRow'
import { useAppStore } from '@/store'
import { i18n } from './i18n'
import { I18nProvider } from './I18nProvider'
import { useLanguageReadiness } from './language-readiness'
import { TranslationScopeProvider, WordsOnceLanguageReady } from './translation-scope-provider'

const catalog = readFileSync(resolve('src/renderer/src/i18n/locales/zh-Hant.json'), 'utf8')
// oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: each part reads only the fields given.
const as = <T,>(value: unknown): T => value as T

beforeEach(() => {
  vi.stubGlobal('fetch', async () => new Response(catalog))
})
afterEach(async () => {
  cleanup()
  vi.unstubAllGlobals()
  useAppStore.setState(useAppStore.getInitialState(), true)
  useLanguageReadiness.setState(useLanguageReadiness.getInitialState(), true)
  await i18n.changeLanguage('en')
})

const card = (
  <WorktreeCardStatusSlot
    worktreeId="repo::/wt"
    status="done"
    showStatus
    showUnreadAction={false}
    isUnread={false}
    unreadTooltip=""
    onToggleUnread={() => {}}
    onPointerDown={() => {}}
  />
)
const words = (root: HTMLElement): string =>
  [
    root.textContent,
    ...[...root.querySelectorAll('[aria-label]')].map((node) => node.getAttribute('aria-label'))
  ].join('|')

it('follows the language where a card was drawn before the catalog had loaded', async () => {
  const parts: [string, ReactNode, string, string][] = [
    ['card', card, 'Done', '完成'],
    [
      'bot',
      <BotAvatarStatusBadge key="b" status="permission" sleeping={false} />,
      'Needs permission',
      '需要權限'
    ],
    ['agent', <AgentStateDot key="a" state="done" />, 'Done', '完成'],
    [
      'parent',
      <WorktreeParentPickerRow
        key="p"
        candidate={as({ branch: 'refs/heads/x', displayName: 'x' })}
        repo={undefined}
        status="done"
        isCurrent={false}
      />,
      'Done',
      '完成'
    ]
  ]
  for (const [name, part, english, word] of parts) {
    const { container, unmount } = render(
      <TranslationScopeProvider>
        <TooltipProvider>{part}</TooltipProvider>
      </TranslationScopeProvider>
    )
    expect(words(container), name).toContain(english)
    i18n.addResourceBundle('zh-Hant', 'translation', JSON.parse(catalog))
    await act(async () => void (await i18n.changeLanguage('zh-Hant')))
    expect(words(container), name).toContain(word)
    expect(words(container), name).not.toContain(english)
    unmount()
    await i18n.changeLanguage('en')
  }
})

it('leaves the words of the left column out until the language is there, then draws them in it', async () => {
  i18n.removeResourceBundle('zh-Hant', 'translation')
  const { container } = render(
    <I18nProvider>
      <WordsOnceLanguageReady>
        <TooltipProvider>
          {card}
          <DoneHeader expanded={false} count={2} onToggle={() => {}} />
        </TooltipProvider>
      </WordsOnceLanguageReady>
    </I18nProvider>
  )
  expect(words(container)).not.toMatch(/[A-Za-z]/)
  act(() => useAppStore.setState({ settings: as({ uiLanguage: 'zh-Hant' }) }))
  expect(words(container)).not.toMatch(/[A-Za-z]/)
  await waitFor(() => expect(words(container)).toContain('完成'))
  expect(words(container)).not.toMatch(/[A-Za-z]/)
})

it('draws them in English for a person who reads English', async () => {
  const { container } = render(
    <I18nProvider>
      <WordsOnceLanguageReady>
        <TooltipProvider>{card}</TooltipProvider>
      </WordsOnceLanguageReady>
    </I18nProvider>
  )
  expect(words(container)).not.toMatch(/[A-Za-z]/)
  act(() => useAppStore.setState({ settings: as({ uiLanguage: 'en' }) }))
  await waitFor(() => expect(words(container)).toContain('Done'))
})
