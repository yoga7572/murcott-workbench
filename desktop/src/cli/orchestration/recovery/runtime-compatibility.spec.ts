import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  resolveCompatibilityCliCommand,
  resolvePackagedWindowsCompatibilityCommand,
  withInvokedCliCommandInNextStep
} from './runtime-compatibility'

afterEach(() => {
  vi.unstubAllEnvs()
})

describe('resolvePackagedWindowsCompatibilityCommand', () => {
  it('accepts the packaged launcher path a shared tool process publishes', () => {
    vi.stubEnv('MURCOTT_WINDOWS_PACKAGED_CLI_LAUNCHER', '1')
    vi.stubEnv(
      'MURCOTT_CLI_COMMAND',
      'C:\\Users\\alice\\AppData\\Local\\Programs\\murcott\\resources\\bin\\murcott-shell.exe'
    )
    expect(resolvePackagedWindowsCompatibilityCommand()).toBe('murcott-shell')
  })

  it('accepts a POSIX murcott-shell-ide path', () => {
    vi.stubEnv('MURCOTT_WINDOWS_PACKAGED_CLI_LAUNCHER', '1')
    vi.stubEnv('MURCOTT_CLI_COMMAND', '/opt/stably-murcott/murcott-shell-ide')
    expect(resolvePackagedWindowsCompatibilityCommand()).toBe('murcott-shell-ide')
  })

  it('accepts mixed-case Windows executable basenames', () => {
    vi.stubEnv('MURCOTT_WINDOWS_PACKAGED_CLI_LAUNCHER', '1')
    vi.stubEnv('MURCOTT_CLI_COMMAND', 'C:\\Program Files\\Murcott\\resources\\bin\\Murcott.exe')
    expect(resolvePackagedWindowsCompatibilityCommand()).toBe('murcott-shell')
  })

  it('still refuses anything that is not the Murcott launcher', () => {
    vi.stubEnv('MURCOTT_WINDOWS_PACKAGED_CLI_LAUNCHER', '1')
    vi.stubEnv('MURCOTT_CLI_COMMAND', 'C:\\Tools\\murcott-shell-dev.exe')
    expect(() => resolvePackagedWindowsCompatibilityCommand()).toThrow(
      'did not provide a valid resume command'
    )
  })
})

describe('resolveCompatibilityCliCommand', () => {
  it('names a dev launcher path as murcott-shell-dev', () => {
    vi.stubEnv('MURCOTT_CLI_COMMAND', '/home/alice/murcott/out/murcott-shell-dev')
    expect(resolveCompatibilityCliCommand()).toBe('murcott-shell-dev')
  })
})

describe('withInvokedCliCommandInNextStep', () => {
  it.runIf(process.platform === 'linux')(
    'rewrites executable commands without corrupting quoted selectors',
    () => {
      vi.stubEnv('MURCOTT_CLI_COMMAND', 'murcott-shell-ide')
      expect(
        withInvokedCliCommandInNextStep(
          "Run `murcott-shell computer get-app-state --app <app> --json --environment 'murcott-shell dev'` to see what the app shows now."
        )
      ).toBe(
        "Run `murcott-shell-ide computer get-app-state --app <app> --json --environment 'murcott-shell dev'` to see what the app shows now."
      )
      expect(
        withInvokedCliCommandInNextStep(
          "Run `murcott-shell computer get-app-state --app <app> --json --environment 'run murcott-shell dev'` to see what the app shows now."
        )
      ).toBe(
        "Run `murcott-shell-ide computer get-app-state --app <app> --json --environment 'run murcott-shell dev'` to see what the app shows now."
      )
      expect(
        withInvokedCliCommandInNextStep(
          "murcott-shell status --environment 'it'\\''$ murcott `murcott-shell dev`' --json"
        )
      ).toBe("murcott-shell-ide status --environment 'it'\\''$ murcott `murcott-shell dev`' --json")
      expect(
        withInvokedCliCommandInNextStep(
          "Do not re-run 'murcott-shell open' to recover, or check 'murcott-shell status --json'."
        )
      ).toBe(
        "Do not re-run 'murcott-shell-ide open' to recover, or check 'murcott-shell-ide status --json'."
      )
      expect(
        withInvokedCliCommandInNextStep('Element "a`b" not found. Run `murcott-shell snapshot`.')
      ).toBe('Element "a`b" not found. Run `murcott-shell-ide snapshot`.')
    }
  )
})
