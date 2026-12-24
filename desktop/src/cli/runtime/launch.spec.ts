import type * as ChildProcess from 'node:child_process'
import { resolve } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'

const spawnMock = vi.hoisted(() =>
  vi.fn((_command: string, _args: string[], _options: { env?: NodeJS.ProcessEnv }) => ({
    once: vi.fn(),
    unref: vi.fn()
  }))
)
vi.mock('node:child_process', async (importOriginal) => ({
  ...(await importOriginal<typeof ChildProcess>()),
  spawn: spawnMock
}))

import { launchMurcottApp } from './launch'

describe('launchMurcottApp', () => {
  afterEach(() => {
    vi.unstubAllEnvs()
    spawnMock.mockClear()
  })

  it('keeps the WSL bridge caller context out of the app and its terminals', () => {
    vi.stubEnv('MURCOTT_OPEN_COMMAND', '')
    vi.stubEnv('MURCOTT_APP_EXECUTABLE', '/opt/murcott/murcott')
    vi.stubEnv('MURCOTT_USER_DATA_PATH', '/tmp/murcott-launch-test-profile')
    vi.stubEnv('MURCOTT_CLI_CWD', '/home/me/repo')
    vi.stubEnv('MURCOTT_CLI_WSL_DISTRO', 'Ubuntu')

    launchMurcottApp()

    expect(spawnMock).toHaveBeenCalledTimes(1)
    const { env } = spawnMock.mock.calls[0][2]
    expect(env).not.toHaveProperty('MURCOTT_CLI_CWD')
    expect(env).not.toHaveProperty('MURCOTT_CLI_WSL_DISTRO')
    expect(env?.MURCOTT_USER_DATA_PATH).toBe(resolve('/tmp/murcott-launch-test-profile'))
  })
})
