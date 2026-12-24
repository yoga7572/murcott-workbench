import { buildPosixFormHookPostCommand } from '../agent-hooks/installation/scripts/hook-post-command'
import { MURCOTT_AGENT_HOOKS_DISABLED_ENV } from '../../shared/agent-hook-listener/transport/agent-hook-suppression-env'
import { buildPosixScrubSafeEnvRestoreLines } from '../../shared/agent-hook-listener/transport/agent-hook-scrub-safe-env'
import { buildWindowsAgentHookPostCommand } from '../agent-hooks/installation/commands/windows-agent-hook-post-command'
import {
  WINDOWS_HOOK_ENDPOINT_LOAD_COMMAND,
  buildPosixHookPayloadCapture,
  buildPosixHookSpoolLines,
  buildWindowsHookEnvironmentGuardLines
} from '../agent-hooks/installation/scripts/hook-stdin-contract'

export type CommandCodeManagedScriptTarget = 'local' | 'posix'

export function buildCommandCodeManagedScript(
  target: CommandCodeManagedScriptTarget = 'local'
): string {
  if (target === 'local' && process.platform === 'win32') {
    return [
      '@echo off',
      'setlocal DisableDelayedExpansion',
      `if "%${MURCOTT_AGENT_HOOKS_DISABLED_ENV}%"=="1" exit /b 0`,
      // The pane may still carry a port and token from before Murcott restarted.
      WINDOWS_HOOK_ENDPOINT_LOAD_COMMAND,
      'if "%MURCOTT_AGENT_HOOK_TOKEN%"=="" if not "%MURCOTT_AGENT_HOOK_PORT%"=="" call :sourceEndpointByPort',
      ...buildWindowsHookEnvironmentGuardLines(),
      buildWindowsAgentHookPostCommand('command-code'),
      'exit /b 0',
      ':sourceEndpointByPort',
      'if not defined APPDATA exit /b 0',
      // CALL reparses arguments, so pass paths through variables and read the port without a child cmd.
      'set "MURCOTT_COMMAND_CODE_ENDPOINT_DIR=%APPDATA%\\murcott-shell-dev\\agent-hooks"',
      'call :scanEndpointDir',
      // Per-worktree profiles live one level down; FOR /R needs a literal root.
      'if not defined MURCOTT_AGENT_HOOK_TOKEN if exist "%APPDATA%\\murcott-shell-dev-wt" for /d %%D in ("%APPDATA%\\murcott-shell-dev-wt\\*") do (',
      '  set "MURCOTT_COMMAND_CODE_ENDPOINT_DIR=%%~fD\\agent-hooks"',
      '  call :scanEndpointDir',
      ')',
      'set "MURCOTT_COMMAND_CODE_ENDPOINT_DIR=%APPDATA%\\murcott-shell\\agent-hooks"',
      'call :scanEndpointDir',
      'exit /b 0',
      ':scanEndpointDir',
      'if defined MURCOTT_AGENT_HOOK_TOKEN exit /b 0',
      'if exist "%MURCOTT_COMMAND_CODE_ENDPOINT_DIR%" for /r "%MURCOTT_COMMAND_CODE_ENDPOINT_DIR%" %%F in (endpoint.cmd) do if exist "%%~fF" (',
      '  set "MURCOTT_COMMAND_CODE_ENDPOINT_FILE=%%~fF"',
      // A candidate can be locked or disappear between enumeration and FOR /F.
      '  call :maybeSourceEndpoint 2>nul',
      ')',
      'exit /b 0',
      ':maybeSourceEndpoint',
      'if defined MURCOTT_AGENT_HOOK_TOKEN exit /b 0',
      'for /f "usebackq tokens=1,* delims==" %%K in ("%MURCOTT_COMMAND_CODE_ENDPOINT_FILE%") do if "%%K"=="set MURCOTT_AGENT_HOOK_PORT" if "%%L"=="%MURCOTT_AGENT_HOOK_PORT%" call "%%MURCOTT_COMMAND_CODE_ENDPOINT_FILE%%" 2>nul',
      'exit /b 0',
      ''
    ].join('\r\n')
  }

  return [
    '#!/bin/sh',
    // Command Code strips TOKEN-named variables from hook env; pane identity survives.
    ...buildPosixScrubSafeEnvRestoreLines(),
    ...buildPosixHookPayloadCapture(),
    `if [ "\${${MURCOTT_AGENT_HOOKS_DISABLED_ENV}:-}" = 1 ]; then exit 0; fi`,
    ...buildPosixHookSpoolLines('command-code'),
    '__murcott_read_ancestor_var() {',
    '  __murcott_name="$1"',
    '  __murcott_pid="${PPID:-}"',
    '  while [ -n "$__murcott_pid" ] && [ "$__murcott_pid" != "0" ] && [ "$__murcott_pid" != "1" ]; do',
    '    __murcott_env=""',
    '    if [ -r "/proc/$__murcott_pid/environ" ]; then',
    '      __murcott_env=$(tr "\\000" "\\n" < "/proc/$__murcott_pid/environ" 2>/dev/null)',
    '    fi',
    '    if [ -z "$__murcott_env" ]; then',
    '      __murcott_env=$(ps eww -p "$__murcott_pid" -o command= 2>/dev/null | tr " " "\\n")',
    '    fi',
    // A scrubbed hook may recover identity, but must never cross a background launch.
    `    if printf '%s\\n' "$__murcott_env" | grep -qx '${MURCOTT_AGENT_HOOKS_DISABLED_ENV}=1'; then return 1; fi`,
    '    __murcott_value=$(printf "%s\\n" "$__murcott_env" | sed -n "s/^${__murcott_name}=//p" | head -n 1)',
    '    if [ -n "$__murcott_value" ]; then',
    '      printf "%s\\n" "$__murcott_value"',
    '      return 0',
    '    fi',
    '    __murcott_pid=$(ps -o ppid= -p "$__murcott_pid" 2>/dev/null | tr -d " ")',
    '  done',
    '  return 1',
    '}',
    '__murcott_fill_token_from_ancestor() {',
    '  __murcott_value=$(__murcott_read_ancestor_var MURCOTT_AGENT_HOOK_TOKEN) || return 0',
    '  [ -n "$__murcott_value" ] && export "MURCOTT_AGENT_HOOK_TOKEN=$__murcott_value"',
    '}',
    '__murcott_endpoint_value() {',
    '  __murcott_endpoint_name="$1"',
    '  __murcott_endpoint_path="$2"',
    '  sed -n "s/^${__murcott_endpoint_name}=//p" "$__murcott_endpoint_path" 2>/dev/null | head -n 1',
    '}',
    '__murcott_fill_from_endpoint_file() {',
    '  __murcott_endpoint_path="$1"',
    '  [ -r "$__murcott_endpoint_path" ] || return 0',
    '  __murcott_endpoint_port=$(__murcott_endpoint_value MURCOTT_AGENT_HOOK_PORT "$__murcott_endpoint_path")',
    '  if [ -n "${MURCOTT_AGENT_HOOK_PORT:-}" ] && [ -n "$__murcott_endpoint_port" ] && [ "$__murcott_endpoint_port" != "$MURCOTT_AGENT_HOOK_PORT" ]; then',
    '    if [ "$__murcott_endpoint_path" = "${MURCOTT_AGENT_HOOK_ENDPOINT:-}" ]; then MURCOTT_AGENT_HOOK_ENDPOINT=; fi',
    '    return 0',
    '  fi',
    '  for __murcott_endpoint_name in MURCOTT_AGENT_HOOK_PORT MURCOTT_AGENT_HOOK_TOKEN MURCOTT_AGENT_HOOK_ENV MURCOTT_AGENT_HOOK_VERSION; do',
    '    eval "__murcott_current=\\${$__murcott_endpoint_name:-}"',
    '    [ -z "$__murcott_current" ] || continue',
    '    __murcott_endpoint_value=$(__murcott_endpoint_value "$__murcott_endpoint_name" "$__murcott_endpoint_path")',
    '    [ -n "$__murcott_endpoint_value" ] && export "$__murcott_endpoint_name=$__murcott_endpoint_value"',
    '  done',
    '}',
    'if [ -n "$MURCOTT_AGENT_HOOK_ENDPOINT" ] && [ -r "$MURCOTT_AGENT_HOOK_ENDPOINT" ]; then',
    '  __murcott_fill_from_endpoint_file "$MURCOTT_AGENT_HOOK_ENDPOINT"',
    'fi',
    '# Recover stripped token metadata by matching the preserved loopback port.',
    'if [ -z "$MURCOTT_AGENT_HOOK_TOKEN" ] && [ -n "$MURCOTT_AGENT_HOOK_PORT" ]; then',
    '  for endpoint in \\',
    '    "$HOME/Library/Application Support/murcott-shell-dev/agent-hooks"/*/endpoint.env \\',
    '    "$HOME/Library/Application Support/murcott-shell-dev/agent-hooks/endpoint.env" \\',
    '    "${XDG_CONFIG_HOME:-$HOME/.config}/murcott-shell-dev/agent-hooks"/*/endpoint.env \\',
    '    "${XDG_CONFIG_HOME:-$HOME/.config}/murcott-shell-dev/agent-hooks/endpoint.env" \\',
    '    "$HOME/Library/Application Support/murcott-shell-dev-wt"/*/agent-hooks/*/endpoint.env \\',
    '    "${XDG_CONFIG_HOME:-$HOME/.config}/murcott-shell-dev-wt"/*/agent-hooks/*/endpoint.env \\',
    '    "$HOME/Library/Application Support/murcott-shell/agent-hooks/endpoint.env" \\',
    '    "${XDG_CONFIG_HOME:-$HOME/.config}/murcott-shell/agent-hooks/endpoint.env"; do',
    '    [ -r "$endpoint" ] || continue',
    '    endpoint_port=$(sed -n "s/^MURCOTT_AGENT_HOOK_PORT=//p" "$endpoint" | head -n 1)',
    '    if [ "$endpoint_port" = "$MURCOTT_AGENT_HOOK_PORT" ]; then',
    '      __murcott_fill_from_endpoint_file "$endpoint"',
    '      MURCOTT_AGENT_HOOK_ENDPOINT="$endpoint"',
    '      break',
    '    fi',
    '  done',
    'fi',
    // Last resort for hosts without an endpoint file: read only the token from the parent TUI.
    'if [ -z "$MURCOTT_AGENT_HOOK_TOKEN" ] && [ -n "$MURCOTT_PANE_KEY" ] && [ -n "$MURCOTT_AGENT_HOOK_PORT" ]; then',
    '  MURCOTT_AGENT_HOOK_ENDPOINT=',
    '  __murcott_fill_token_from_ancestor',
    'fi',
    'if [ -z "$MURCOTT_AGENT_HOOK_PORT" ] || [ -z "$MURCOTT_AGENT_HOOK_TOKEN" ] || [ -z "$MURCOTT_PANE_KEY" ]; then',
    '  spool_hook_event',
    '  exit 0',
    'fi',
    // Bound stalled posts and keep payloads and tokens off curl argv.
    ...buildPosixFormHookPostCommand({
      pathname: '/hook/command-code',
      includeLaunchToken: true,
      dataUrlencodeFields: [
        'paneKey=${MURCOTT_PANE_KEY}',
        'tabId=${MURCOTT_TAB_ID}',
        'worktreeId=${MURCOTT_WORKTREE_ID}',
        'env=${MURCOTT_AGENT_HOOK_ENV}',
        'version=${MURCOTT_AGENT_HOOK_VERSION}'
      ],
      suffix: ' >/dev/null 2>&1 || spool_hook_event'
    }),
    'exit 0',
    ''
  ].join('\n')
}
