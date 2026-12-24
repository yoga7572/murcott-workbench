import {
  WINDOWS_CLAUDE_BACKGROUND_JOB_GUARD,
  buildPosixClaudeBackgroundJobGuardLines
} from '../../agent-hooks/installation/scripts/claude-background-job-guard'
import { buildPosixFormHookPostCommand } from '../../agent-hooks/installation/scripts/hook-post-command'
import {
  WINDOWS_HOOK_ENDPOINT_LOAD_COMMAND,
  WINDOWS_HOOK_STDIN_READER
} from '../../agent-hooks/installation/scripts/hook-stdin-contract'
import {
  CLAUDE_STATUSLINE_MIN_POST_INTERVAL_SECONDS,
  CLAUDE_STATUSLINE_PATHNAME
} from '../../../shared/agent-usage/rate-limits/claude-statusline-rate-limits'
import { buildWindowsGuardedCmdHookCommand } from '../../agent-hooks/installation/commands/windows-guarded-cmd-hook-command'
import { getManagedCommand } from './hook-settings'

const STATUSLINE_CLEANUP_LABEL = 'murcott_statusline_cleanup'
const STATUSLINE_PROBE_LABEL = 'murcott_statusline_probe'

// Guard cmd-safe paths across Git Bash and PowerShell without per-tick PowerShell startup; unsafe paths stay non-draining on runtime-home.
export function getManagedStatusLineCommand(scriptPath: string): string {
  if (process.platform !== 'win32') {
    return getManagedCommand(scriptPath)
  }
  return (
    buildWindowsGuardedCmdHookCommand(scriptPath, { quoting: 'shell-neutral' }) ??
    getManagedCommand(scriptPath, { stdinMayStayOpen: true })
  )
}

// Forward live usage without OAuth polling; emit no stdout to preserve the terminal statusline.
export function getManagedStatusLineScript(target: 'local' | 'posix' = 'local'): string {
  if (target === 'local' && process.platform === 'win32') {
    return [
      '@echo off',
      'setlocal DisableDelayedExpansion',
      WINDOWS_CLAUDE_BACKGROUND_JOB_GUARD,
      // Endpoint refresh never sets the pane key, so this guard can precede stdin capture.
      'if "%MURCOTT_PANE_KEY%"=="" exit /b 0',
      // UUID suffixes and sanitized legacy delimiters keep filenames safe.
      'set "MURCOTT_STATUSLINE_PANE_ID=%MURCOTT_PANE_KEY:~-36%"',
      'set "MURCOTT_STATUSLINE_PANE_ID=%MURCOTT_STATUSLINE_PANE_ID::=_%"',
      // Buffer before spawning curl; per-pane names avoid same-second %RANDOM% collisions.
      'set "MURCOTT_STATUSLINE_PAYLOAD_FILE=%TEMP%\\murcott-claude-statusline-%MURCOTT_STATUSLINE_PANE_ID%.tmp"',
      `${WINDOWS_HOOK_STDIN_READER} >"%MURCOTT_STATUSLINE_PAYLOAD_FILE%" 2>nul`,
      // Builtin throttling avoids findstr and curl spawns on streaming ticks.
      'set "MURCOTT_STATUSLINE_STAMP_FILE=%TEMP%\\murcott-claude-statusline-last-%MURCOTT_STATUSLINE_PANE_ID%.tmp"',
      'set "MURCOTT_STATUSLINE_NOW="',
      'set "MURCOTT_STATUSLINE_TIME=%TIME: =0%"',
      'for /f "tokens=1-3 delims=:.," %%a in ("%MURCOTT_STATUSLINE_TIME%") do set /a "MURCOTT_STATUSLINE_NOW=(1%%a %% 100)*3600+(1%%b %% 100)*60+(1%%c %% 100)" 2>nul',
      'set "MURCOTT_STATUSLINE_LAST="',
      'set "MURCOTT_STATUSLINE_ELAPSED="',
      'if exist "%MURCOTT_STATUSLINE_STAMP_FILE%" set /p MURCOTT_STATUSLINE_LAST=<"%MURCOTT_STATUSLINE_STAMP_FILE%"',
      'if defined MURCOTT_STATUSLINE_LAST for /f "delims=0123456789" %%d in ("%MURCOTT_STATUSLINE_LAST%") do set "MURCOTT_STATUSLINE_LAST="',
      'if defined MURCOTT_STATUSLINE_NOW if defined MURCOTT_STATUSLINE_LAST set /a "MURCOTT_STATUSLINE_ELAPSED=MURCOTT_STATUSLINE_NOW-MURCOTT_STATUSLINE_LAST" 2>nul',
      `if not defined MURCOTT_STATUSLINE_ELAPSED goto :${STATUSLINE_PROBE_LABEL}`,
      `if %MURCOTT_STATUSLINE_ELAPSED% GEQ 0 if %MURCOTT_STATUSLINE_ELAPSED% LSS ${CLAUDE_STATUSLINE_MIN_POST_INTERVAL_SECONDS} goto :${STATUSLINE_CLEANUP_LABEL}`,
      `:${STATUSLINE_PROBE_LABEL}`,
      // Non-subscriber payloads lack rate_limits; skip their endpoint lookup and curl spawn.
      // Escaped quotes match the JSON key, avoiding false matches in paths.
      '"%SystemRoot%\\System32\\findstr.exe" /c:\\"rate_limits\\" "%MURCOTT_STATUSLINE_PAYLOAD_FILE%" >nul 2>nul',
      `if errorlevel 1 goto :${STATUSLINE_CLEANUP_LABEL}`,
      // Refresh stale endpoint coordinates after Murcott restarts, falling back to PTY env.
      WINDOWS_HOOK_ENDPOINT_LOAD_COMMAND,
      `if "%MURCOTT_AGENT_HOOK_PORT%"=="" goto :${STATUSLINE_CLEANUP_LABEL}`,
      `if "%MURCOTT_AGENT_HOOK_TOKEN%"=="" goto :${STATUSLINE_CLEANUP_LABEL}`,
      // Stamp only eligible posts so skipped ticks never postpone the next post.
      'if defined MURCOTT_STATUSLINE_NOW (>"%MURCOTT_STATUSLINE_STAMP_FILE%" echo %MURCOTT_STATUSLINE_NOW%)',
      // An always-defined field posts empty configDir when unset, rather than a literal %VAR%.
      'set "MURCOTT_STATUSLINE_CONFIG_DIR_FIELD=configDir="',
      'if defined CLAUDE_CONFIG_DIR set "MURCOTT_STATUSLINE_CONFIG_DIR_FIELD=configDir=%CLAUDE_CONFIG_DIR%"',
      'set "MURCOTT_HOOK_CURL_CFG="',
      'if defined MURCOTT_AGENT_HOOK_CURL_CONFIG if exist "%MURCOTT_AGENT_HOOK_CURL_CONFIG%" set "MURCOTT_HOOK_CURL_CFG=%MURCOTT_AGENT_HOOK_CURL_CONFIG%"',
      'if defined MURCOTT_HOOK_CURL_CFG (',
      [
        '  "%SystemRoot%\\System32\\curl.exe" -sS -X POST',
        `"http://127.0.0.1:%MURCOTT_AGENT_HOOK_PORT%${CLAUDE_STATUSLINE_PATHNAME}"`,
        '--connect-timeout 0.5 --max-time 1.5 --noproxy "127.0.0.1"',
        '-H "Content-Type: application/x-www-form-urlencoded"',
        '-K "%MURCOTT_HOOK_CURL_CFG%"',
        '--data-urlencode "paneKey=%MURCOTT_PANE_KEY%"',
        '--data-urlencode "%MURCOTT_STATUSLINE_CONFIG_DIR_FIELD%"',
        '--data-urlencode "env=%MURCOTT_AGENT_HOOK_ENV%"',
        '--data-urlencode "version=%MURCOTT_AGENT_HOOK_VERSION%"',
        '--data-urlencode "payload@%MURCOTT_STATUSLINE_PAYLOAD_FILE%"',
        '>nul 2>&1'
      ].join(' '),
      ') else (',
      [
        '  "%SystemRoot%\\System32\\curl.exe" -sS -X POST',
        `"http://127.0.0.1:%MURCOTT_AGENT_HOOK_PORT%${CLAUDE_STATUSLINE_PATHNAME}"`,
        '--connect-timeout 0.5 --max-time 1.5 --noproxy "127.0.0.1"',
        '-H "Content-Type: application/x-www-form-urlencoded"',
        '-H "X-Murcott-Agent-Hook-Token: %MURCOTT_AGENT_HOOK_TOKEN%"',
        '--data-urlencode "paneKey=%MURCOTT_PANE_KEY%"',
        '--data-urlencode "%MURCOTT_STATUSLINE_CONFIG_DIR_FIELD%"',
        '--data-urlencode "env=%MURCOTT_AGENT_HOOK_ENV%"',
        '--data-urlencode "version=%MURCOTT_AGENT_HOOK_VERSION%"',
        '--data-urlencode "payload@%MURCOTT_STATUSLINE_PAYLOAD_FILE%"',
        '>nul 2>&1'
      ].join(' '),
      ')',
      `:${STATUSLINE_CLEANUP_LABEL}`,
      'del "%MURCOTT_STATUSLINE_PAYLOAD_FILE%" >nul 2>nul',
      'exit /b 0',
      ''
    ].join('\r\n')
  }

  return [
    '#!/bin/sh',
    // Builtin capture avoids per-tick cat spawns.
    'payload=',
    'while IFS= read -r murcott_statusline_line || [ -n "$murcott_statusline_line" ]; do',
    '  payload="${payload}${murcott_statusline_line}\n"',
    'done',
    'payload=${payload%?}',
    'if [ -z "$payload" ]; then',
    '  exit 0',
    'fi',
    ...buildPosixClaudeBackgroundJobGuardLines(),
    // Non-subscriber payloads lack rate_limits; avoid spawning curl for them.
    'case "$payload" in',
    '  *\'"rate_limits"\'*) ;;',
    '  *) exit 0 ;;',
    'esac',
    'if [ -n "$MURCOTT_AGENT_HOOK_ENDPOINT" ] && [ -r "$MURCOTT_AGENT_HOOK_ENDPOINT" ]; then',
    '  . "$MURCOTT_AGENT_HOOK_ENDPOINT" 2>/dev/null || :',
    'fi',
    'if [ -z "$MURCOTT_AGENT_HOOK_PORT" ] || [ -z "$MURCOTT_AGENT_HOOK_TOKEN" ] || [ -z "$MURCOTT_PANE_KEY" ]; then',
    '  exit 0',
    'fi',
    // The stable leaf UUID excludes path-unsafe and overlong tab IDs.
    'murcott_statusline_pane_id=${MURCOTT_PANE_KEY##*:}',
    // Legacy numeric leaf IDs were tab-local; include a safe tab ID to isolate their stamps.
    'case "$murcott_statusline_pane_id" in',
    "  ''|*[!0-9]*) ;;",
    '  *)',
    '    murcott_statusline_tab_id=${MURCOTT_PANE_KEY%:*}',
    '    case "$murcott_statusline_tab_id" in',
    "      ''|*[!A-Za-z0-9._-]*) ;;",
    '      *) murcott_statusline_pane_id="${murcott_statusline_tab_id}_${murcott_statusline_pane_id}" ;;',
    '    esac',
    '    ;;',
    'esac',
    'murcott_statusline_stamp="${TMPDIR:-/tmp}/murcott-claude-statusline-last-${murcott_statusline_pane_id}"',
    // Use the payload clock to avoid per-tick date spawns; fall back if the schema changes.
    'murcott_statusline_now=',
    'case "$payload" in',
    '  *\'"total_duration_ms"\'*)',
    '    murcott_statusline_duration=${payload#*\'"total_duration_ms"\'}',
    '    murcott_statusline_duration=${murcott_statusline_duration#*:}',
    '    murcott_statusline_duration=${murcott_statusline_duration#"${murcott_statusline_duration%%[![:space:]]*}"}',
    '    murcott_statusline_duration=${murcott_statusline_duration%%[!0-9]*}',
    '    case "$murcott_statusline_duration" in',
    '      0|[1-9]|[1-9][0-9]*)',
    '        if [ "${#murcott_statusline_duration}" -le 15 ]; then',
    '          murcott_statusline_now=$((murcott_statusline_duration / 1000))',
    '        fi',
    '        ;;',
    '    esac',
    '    ;;',
    'esac',
    'if [ -z "$murcott_statusline_now" ]; then',
    '  murcott_statusline_now=$(date +%s 2>/dev/null) || murcott_statusline_now=',
    'fi',
    // Canonical decimals avoid fatal dash octal errors (008); malformed stamps must fail open.
    'case "$murcott_statusline_now" in 0|[1-9]|[1-9][0-9]*) ;; *) murcott_statusline_now= ;; esac',
    'if [ -n "$murcott_statusline_now" ] && [ -f "$murcott_statusline_stamp" ]; then',
    '  murcott_statusline_last=',
    '  IFS= read -r murcott_statusline_last <"$murcott_statusline_stamp" 2>/dev/null || :',
    '  case "$murcott_statusline_last" in 0|[1-9]|[1-9][0-9]*) ;; *) murcott_statusline_last= ;; esac',
    '  if [ "${#murcott_statusline_last}" -gt 15 ]; then murcott_statusline_last=; fi',
    '  if [ -n "$murcott_statusline_last" ]; then',
    '    murcott_statusline_elapsed=$((murcott_statusline_now - murcott_statusline_last))',
    `    if [ "$murcott_statusline_elapsed" -ge 0 ] && [ "$murcott_statusline_elapsed" -lt ${CLAUDE_STATUSLINE_MIN_POST_INTERVAL_SECONDS} ]; then`,
    '      exit 0',
    '    fi',
    '  fi',
    'fi',
    'if [ -n "$murcott_statusline_now" ]; then',
    '  printf \'%s\' "$murcott_statusline_now" >"$murcott_statusline_stamp" 2>/dev/null || :',
    'fi',
    ...buildPosixFormHookPostCommand({
      pathname: CLAUDE_STATUSLINE_PATHNAME,
      dataUrlencodeFields: [
        'paneKey=${MURCOTT_PANE_KEY}',
        'configDir=${CLAUDE_CONFIG_DIR}',
        'env=${MURCOTT_AGENT_HOOK_ENV}',
        'version=${MURCOTT_AGENT_HOOK_VERSION}'
      ],
      suffix: ' >/dev/null 2>&1 || true'
    }),
    'exit 0',
    ''
  ].join('\n')
}
