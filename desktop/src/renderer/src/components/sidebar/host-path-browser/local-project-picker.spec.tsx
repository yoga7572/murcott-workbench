// @vitest-environment happy-dom
import React from 'react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { RemoteFileBrowser } from './RemoteFileBrowser'

const pick = vi.fn()
const open = vi.fn()
const select = vi.fn()
vi.mock('@/web/window-bridge', () => ({ windowBridge: () => ({ pickLocalProject: pick }) }))
vi.mock('@/i18n/use-translate', () => ({
  useTranslate: () => (_key: string, fallback: string) => fallback
}))
vi.mock('@/runtime/rpc/calls/runtime-rpc-call', () => ({
  callRuntimeRpc: async () => ({
    projectKind: 'git',
    resolvedPath: '/test/repo',
    entries: [
      { name: '.git', isDirectory: true },
      { name: 'README.md', isDirectory: false }
    ],
    pathFlavor: 'posix'
  })
}))

beforeEach(() => {
  vi.clearAllMocks()
})
afterEach(cleanup)

function show(env: string) {
  return render(
    <RemoteFileBrowser
      runtimeEnvironmentId={env}
      initialPath="/test/repo"
      localProject={{ busy: false, busyLabel: null, open }}
      onSelect={select}
      onCancel={vi.fn()}
    />
  )
}

it('opens the displayed Git path without a second form, including after cancelling the macOS picker', async () => {
  pick.mockResolvedValueOnce(null)
  show('murcott-local')
  const submit = await screen.findByText('Open Git project')
  fireEvent.click(screen.getByText('Choose in macOS…'))
  await waitFor(() => expect((submit as HTMLButtonElement).disabled).toBe(false))
  expect(pick).toHaveBeenCalledOnce()
  expect(select).not.toHaveBeenCalled()
  expect(open).not.toHaveBeenCalled()
  fireEvent.click(submit)
  expect(open).toHaveBeenCalledWith('git', '/test/repo')
})

it('limits the local list to folders and still finds hidden folders on demand', async () => {
  show('murcott-local')
  await screen.findByText('Open Git project')
  expect(screen.getByText('No subfolders to show')).toBeTruthy()
  expect(screen.queryByText('README.md')).toBeNull()
  expect(screen.queryByText('.git')).toBeNull()
  fireEvent.change(screen.getByRole('combobox'), { target: { value: '.git' } })
  await screen.findByText('.git')
})

it('never offers the Mac picker or local action for another runtime', async () => {
  show('paired')
  await screen.findByText('.git')
  expect(screen.getByText('README.md')).toBeTruthy()
  expect(screen.queryByText('Choose in macOS…')).toBeNull()
  fireEvent.click(screen.getByText('Select folder'))
  expect(select).toHaveBeenCalledWith('/test/repo')
  expect(open).not.toHaveBeenCalled()
  expect(pick).not.toHaveBeenCalled()
})
