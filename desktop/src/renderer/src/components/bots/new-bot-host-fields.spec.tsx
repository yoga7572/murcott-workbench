// @vitest-environment happy-dom
// New bot and the settings of a bot offer only what the host takes. The host's own registry answers here,
// so a field that comes back and is refused fails a test instead of a person.
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { TooltipProvider } from '@/components/ui/tooltip'
import { useAppStore } from '@/store'
import type { Bot } from '../../../../shared/bot-types'
import { createBots } from '../../../../../../core/bots/registry.mjs'
import { NewBotDialog } from './NewBotDialog'
import { BotSettingsRoot } from './settings-view/BotSettingsRoot'

const made = vi.hoisted(() => ({
  create: (_params: unknown): unknown => null
}))
vi.mock('@/lib/bot-catalog', async (original) => ({
  ...(await original<Record<string, unknown>>()),
  // As the wire carries it: what is undefined is not sent.
  createBot: async (_host: string, params: unknown) =>
    made.create(JSON.parse(JSON.stringify(params))),
  openBotHomeTab: async () => true,
  useHostBots: () => []
}))
vi.mock('./use-bot-agent-choices', async (original) => ({
  ...(await original<Record<string, unknown>>()),
  useNewBotAgentMenu: () => ({ model: { state: 'loading' }, choices: ['claude'] })
}))
vi.mock('./use-delete-bot', () => ({ useDeleteBot: () => async () => false }))

let dir = ''
let bots: ReturnType<typeof createBots>
const sent: Record<string, unknown>[] = []

beforeEach(() => {
  vi.stubGlobal('api', {})
  dir = mkdtempSync(join(tmpdir(), 'new-bot-'))
  let n = 0
  bots = createBots({
    db: join(dir, 'bots.sqlite'),
    homesRoot: join(dir, 'homes'),
    emit: () => {},
    clock: () => 1,
    ids: () => `id-${++n}`
  })
  sent.length = 0
  made.create = (params) => {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the dialog sends an object.
    sent.push(params as Record<string, unknown>)
    return bots.create(params)
  }
  useAppStore.setState(useAppStore.getInitialState(), true)
})

afterEach(() => {
  cleanup()
  bots.close()
  rmSync(dir, { recursive: true, force: true })
  vi.unstubAllGlobals()
})

it('makes a bot from a name alone, and shows no field that the host would refuse', async () => {
  render(
    <TooltipProvider>
      {/* Opened from a project, as the page may do: the project is not sent. */}
      <NewBotDialog open onOpenChange={() => {}} initialProjectId="p" />
    </TooltipProvider>
  )
  fireEvent.change(await screen.findByLabelText('Name'), { target: { value: 'Ada' } })
  expect(screen.getByText('Agent')).toBeTruthy()
  expect(screen.queryByRole('textbox', { name: 'Identity' })).toBeNull()
  expect(screen.queryByText('Host')).toBeNull()
  expect(screen.queryByText(/project/i)).toBeNull()
  fireEvent.click(screen.getByRole('button', { name: /Create/ }))
  await waitFor(() => expect(sent).toHaveLength(1))
  expect(bots.list().map((bot: Bot) => bot.name)).toEqual(['Ada'])
})

it('takes no picture file, which the host cannot keep', async () => {
  render(
    <TooltipProvider>
      <NewBotDialog open onOpenChange={() => {}} />
    </TooltipProvider>
  )
  fireEvent.click(await screen.findByRole('button', { name: 'Change picture' }))
  expect(await screen.findByText(/Mascot \d+ of/)).toBeTruthy()
  expect(screen.queryByRole('button', { name: 'Upload' })).toBeNull()
})

it('shows of a bot that exists only what the host changes', () => {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the registry makes whole records.
  const bot = bots.create({ name: 'Ada' }) as Bot
  const updates: Record<string, unknown>[] = []
  render(
    <TooltipProvider>
      <BotSettingsRoot
        bot={bot}
        home={null}
        update={async (next) => {
          updates.push(next)
          return bots.update({ botId: bot.id, updates: next })
        }}
        open={() => {}}
        onDeleted={() => {}}
      />
    </TooltipProvider>
  )
  for (const text of [
    'Agent and model',
    'Permissions',
    'Project',
    'Needs permission',
    'Task complete',
    "Couldn't finish"
  ]) {
    expect(screen.queryByText(text), text).toBeNull()
  }
  expect(screen.getByText('Computer')).toBeTruthy()
  expect(screen.getByText('Delete bot…')).toBeTruthy()
  // Every switch is worked: the host takes it, or it is kept in this window.
  for (const control of screen.getAllByRole('switch')) {
    fireEvent.click(control)
  }
  expect(updates).toEqual([{ paused: true }])
  expect(bots.list()[0].paused).toBe(true)
})
