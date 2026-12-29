// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { useAppStore } from '@/store'
import { TooltipProvider } from '@/components/ui/tooltip'
import { advancedExpandedWide } from './NewWorkspaceComposerCard.fixture'

beforeEach(() => {
  vi.stubGlobal('api', {
    fs: { readDir: async () => [] },
    repos: {
      getBaseRefDefault: async ({ startFrom }: { startFrom?: string }) => ({
        defaultBaseRef: 'origin/main',
        remoteCount: 1,
        unpushed: { base: startFrom, branch: 'main', ref: 'refs/heads/main', count: 1 }
      })
    }
  })
  const [repo] = advancedExpandedWide.store?.repos ?? []
  useAppStore.setState({
    ...advancedExpandedWide.store,
    repos: [
      {
        ...repo,
        symlinkPaths: ['node_modules'],
        hookSettings: { mode: 'auto', scripts: { setup: 'pnpm install', archive: '' } }
      }
    ]
  })
})
afterEach(() => {
  cleanup()
  useAppStore.setState(useAppStore.getInitialState(), true)
  vi.unstubAllGlobals()
})

it('shows in the dialog what the new worktree goes without, and the settings the project has', async () => {
  render(<TooltipProvider>{advancedExpandedWide.render()}</TooltipProvider>)
  expect((await screen.findByRole('status')).textContent).toContain(
    'Local main has 1 commit not pushed yet. The new worktree starts from origin/main and does not include it.'
  )
  expect(screen.getByRole('textbox', { name: 'Setup script' })).toBeTruthy()
  expect(screen.getByRole('button', { name: 'Add path' })).toBeTruthy()
  expect(screen.getByText(/^These are the project's settings/)).toBeTruthy()
})

it('keeps Note editable without offering unsupported nesting or sparse checkout', async () => {
  render(<TooltipProvider>{advancedExpandedWide.render()}</TooltipProvider>)
  await screen.findByRole('status')
  expect(screen.queryByText('Nest under')).toBeNull()
  expect(screen.queryByText('Checkout')).toBeNull()
  expect(screen.queryByText('More options')).toBeNull()
  const note = screen.getByRole('textbox', { name: 'Note' })
  fireEvent.change(note, { target: { value: 'Review the changes before starting' } })
  expect(screen.getByDisplayValue('Review the changes before starting')).toBe(note)
})
