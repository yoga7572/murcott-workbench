// @vitest-environment happy-dom
import { readFileSync } from 'node:fs'
import { act, cleanup, render } from '@testing-library/react'
import { afterEach, expect, it } from 'vitest'
import { i18n } from '@/i18n/i18n'
import type {
  NativeChatSubagentState,
  NativeChatToolCallBlock
} from '../../../../../shared/native-chat/native-chat-types'
import { nativeChatToolRunHeader } from '../../../../../shared/native-chat/tools/native-chat-tool-run-header'
import { nativeChatToolRunSentence } from '../tools/runs/native-chat-tool-run-label'
import { NativeChatSubagentRun } from './NativeChatSubagentRun'

afterEach(async () => {
  cleanup()
  await i18n.changeLanguage('en')
})

function call(name: string, state?: NativeChatToolCallBlock['state']): NativeChatToolCallBlock {
  return { type: 'tool-call', name, state, input: {} }
}

function status(state: NativeChatSubagentState) {
  const agents = [{ id: 'one', state, label: 'Beacon', agentType: 'Explore' }]
  return <NativeChatSubagentRun block={{ type: 'subagent-group', groupId: 'g', agents }} />
}

it('keeps the trailing group live without claiming completed calls are still running', () => {
  const bash = call('Bash', 'completed')
  const agent = call('Agent', 'completed')
  const run = nativeChatToolRunHeader([bash, bash, agent], { activeTurnIsWorking: true })
  expect(run.live).toBe(true)
  expect(nativeChatToolRunSentence(run.work, run)).toBe('Ran 2 commands and ran 1 agent')
  expect(nativeChatToolRunSentence([...run.work, call('Edit', 'running')], run)).toBe(
    'Ran 2 commands, ran 1 agent, and editing 1 file'
  )
})

it('counts unfinished and finished calls separately, even in the same category', () => {
  const mixed = [call('Agent', 'completed'), call('Agent', 'running')]
  expect(nativeChatToolRunSentence(mixed, { live: true })).toBe('Ran 1 agent and running 1 agent')
  expect(nativeChatToolRunSentence(mixed, { live: false })).toBe('Ran 2 agents')
  expect(nativeChatToolRunSentence([call('Agent')], { live: true })).toBe('Running 1 agent')
})

it('keeps failed calls out of the running count without marking the run successful', () => {
  const run = nativeChatToolRunHeader([call('Agent', 'failed'), call('Bash', 'running')], {
    activeTurnIsWorking: true
  })
  expect(nativeChatToolRunSentence(run.work, run)).toBe('Ran 1 agent and running 1 command')
  expect(run.failedCallCount).toBe(1)
  expect(run.succeeded).toBe(false)
})

it('keeps a named child’s own status visible when its details are closed', () => {
  const view = render(status('working'))
  for (const [state, word] of [
    ['working', 'Working'],
    ['completed', 'Completed'],
    ['failed', 'Failed'],
    ['stopped', 'Stopped'],
    ['unverifiable', 'Status unavailable']
  ] as const) {
    view.rerender(status(state))
    expect(view.container.textContent).toContain(word)
    expect(view.getByRole('button', { name: /^Beacon/ }).getAttribute('aria-expanded')).toBe(
      'false'
    )
  }
})

it.each([
  ['zh', '已运行 1 个智能体', '正在编辑 1 个文件'],
  ['zh-Hant', '已執行 1 個代理程式', '正在編輯 1 個檔案']
])('uses the %s catalog for both child state and mixed activity', async (language, agent, edit) => {
  const catalog = readFileSync(`src/renderer/src/i18n/locales/${language}.json`, 'utf8')
  i18n.addResourceBundle(language, 'translation', JSON.parse(catalog))
  await act(async () => void (await i18n.changeLanguage(language)))
  const summary = nativeChatToolRunSentence([call('Agent', 'completed'), call('Edit', 'running')], {
    live: true
  })
  expect(summary).toContain(agent)
  expect(summary).toContain(edit)
  const view = render(status('completed'))
  expect(view.container.textContent).toContain('已完成')
  expect(view.getByRole('button', { name: /Beacon.*已完成/ })).toBeTruthy()
})
