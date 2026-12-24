import { basename } from 'node:path'
import { RuntimeClientError } from '../../runtime/connection/types'

// A packaged launcher and a shared tool process publish MURCOTT_CLI_COMMAND as their executable's path.
function compatibilityCommand(
  raw: string | undefined
): 'murcott-shell' | 'murcott-shell-ide' | 'murcott-shell-dev' | undefined {
  const name = basename((raw ?? '').trim().replaceAll('\\', '/'))
    .replace(/\.(exe|cmd)$/i, '')
    .toLowerCase()
  return name === 'murcott-shell' || name === 'murcott-shell-ide' || name === 'murcott-shell-dev'
    ? name
    : undefined
}

export function resolveCompatibilityCliCommand():
  | 'murcott-shell'
  | 'murcott-shell-ide'
  | 'murcott-shell-dev' {
  return (
    compatibilityCommand(process.env.MURCOTT_CLI_COMMAND) ??
    (process.platform === 'linux' ? 'murcott-shell-ide' : 'murcott-shell')
  )
}

export function resolvePackagedWindowsCompatibilityCommand():
  | 'murcott-shell'
  | 'murcott-shell-ide'
  | undefined {
  if (process.env.MURCOTT_WINDOWS_PACKAGED_CLI_LAUNCHER !== '1') {
    return undefined
  }
  const command = compatibilityCommand(process.env.MURCOTT_CLI_COMMAND)
  if (command === 'murcott-shell' || command === 'murcott-shell-ide') {
    return command
  }
  throw new RuntimeClientError(
    'invalid_argument',
    'The packaged Murcott launcher did not provide a valid resume command. No question was created.'
  )
}

export async function flushOrchestrationStdout(): Promise<void> {
  await new Promise<void>((resolve, reject) => {
    process.stdout.write('', (error) => {
      if (error) {
        reject(error)
      } else {
        resolve()
      }
    })
  })
}

export function isDevCliInvocation(): boolean {
  return (
    process.env.MURCOTT_DEV_CLI_INVOCATION === '1' ||
    (process.env.MURCOTT_USER_DATA_PATH?.includes('murcott-shell-dev') ?? false)
  )
}

// Linux desktop installs the app CLI as `murcott-shell-ide` (GNOME's screen reader owns `murcott-shell`), while
// Murcott terminals advertise their shim via MURCOTT_CLI_COMMAND, dev launchers are `murcott-shell-dev`, and
// SSH/headless Node CLIs stay `murcott-shell`.
export function resolveInvokedCliCommand(): string {
  if (process.platform !== 'linux') {
    return 'murcott-shell'
  }
  const configured = process.env.MURCOTT_CLI_COMMAND?.trim()
  if (configured) {
    return basename(configured)
  }
  if (isDevCliInvocation()) {
    return 'murcott-shell-dev'
  }
  return process.env.ELECTRON_RUN_AS_NODE === '1' ? 'murcott-shell-ide' : 'murcott-shell'
}

// Command lines only: leaves `name:murcott`, paths, `murcott://`, `murcott-shell-ide` and quoted `murcott-shell` names intact.
const CLI_COMMAND_WORD = /(^|[\s`(])murcott-shell(?=\s|$)/gm
// Skip whole quoted flag values (e.g. `--environment 'run murcott-shell dev'`) so no alternative rewrites inside them.
const NEXT_STEP_CLI_COMMAND_SEGMENT =
  /((?:^|[\s(`])--?[a-zA-Z0-9][-\w]*[=\s](?:'(?:[^']|'\\'')*'|"(?:[^"\\]|\\.)*"))|(^|[`$']\s*|\b(?:Run|run)\s+)murcott-shell(?=\s|$)/gm

export function withInvokedCliCommand(text: string): string {
  const command = resolveInvokedCliCommand()
  return command === 'murcott-shell'
    ? text
    : text.replace(CLI_COMMAND_WORD, (_match, prefix: string) => `${prefix}${command}`)
}

export function withInvokedCliCommandInNextStep(text: string): string {
  const command = resolveInvokedCliCommand()
  return command === 'murcott-shell'
    ? text
    : text.replace(
        NEXT_STEP_CLI_COMMAND_SEGMENT,
        (match, flagValue: string | undefined, prefix: string | undefined) =>
          flagValue !== undefined ? match : `${prefix ?? ''}${command}`
      )
}

export function withInvokedCliCommandInErrorData(data: unknown): unknown {
  if (!data || typeof data !== 'object' || !('nextSteps' in data)) {
    return data
  }
  const rawSteps = (data as { nextSteps?: unknown }).nextSteps
  if (!Array.isArray(rawSteps)) {
    return data
  }
  return {
    ...data,
    nextSteps: rawSteps.map((step) =>
      typeof step === 'string' ? withInvokedCliCommandInNextStep(step) : step
    )
  }
}
