// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { TooltipProvider } from '@/components/ui/tooltip'
import { i18n } from '@/i18n/i18n'
import type { TerminalPaneController } from './use-terminal-pane-controller'
import { TerminalPaneLazyOverlays } from './TerminalPaneLazyOverlays'

afterEach(async () => {
  cleanup()
  document.body.replaceChildren()
  await i18n.changeLanguage('en')
})

function pane(error: string): { container: HTMLElement; close: ReturnType<typeof vi.fn> } {
  const container = document.body.appendChild(document.createElement('div'))
  const close = vi.fn()
  const controller = {
    activePane: { id: 7, container, terminal: { focus: () => {} } },
    handleCloseExitedPane: close,
    handleRequestClosePane: close,
    dismissTerminalError: () => {},
    isActive: true,
    paneTransportsRef: { current: new Map() },
    sessionStateSaveFailureMessage: null,
    showSshReconnectOverlay: false,
    tabId: 'web-terminal-t',
    visibleTerminalError: { error, sshReconnectOwned: false },
    worktreeId: 'r::/w'
  } as unknown as TerminalPaneController
  render(
    <TooltipProvider>
      <TerminalPaneLazyOverlays
        controller={controller}
        paneOnClient={false}
        errorReplacedByStartCard={false}
        hasOpenedSearch={false}
      />
    </TooltipProvider>
  )
  return { container, close }
}

it('says in plain words that the terminal has ended and offers only to close it', async () => {
  const { container, close } = pane('terminal_has_ended')
  const said = await screen.findByRole('alert')
  expect(said.textContent).toContain('Terminal exited')
  expect(container.textContent).not.toMatch(/terminal_has_ended|issue|error/i)
  expect(screen.getAllByRole('button').map((button) => button.textContent)).toEqual(['Close'])
  fireEvent.click(screen.getByRole('button', { name: 'Close' }))
  expect(close).toHaveBeenCalledWith(7)
})

it('an error that is one is still shown as one', async () => {
  const { container } = pane('boom')
  await vi.waitFor(() => expect(container.textContent).toContain('boom'))
})
