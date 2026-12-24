import type { AgentHookSource } from '../../../../shared/agent-hook-listener/transport/agent-hook-relay'

/** Extra form lines precede payload@- and must end with ` ^`. */
export function buildWindowsAgentHookPostCommand(
  source: AgentHookSource | { delayedExpansion: AgentHookSource; stdinFile?: string },
  extraFormLines: readonly string[] = []
): string {
  const delayed = typeof source === 'object'
  const delimiter = delayed ? '!' : '%'
  const sourceName = delayed ? source.delayedExpansion : source
  const stdinPrefix = delayed && source.stdinFile ? `<"${source.stdinFile}" ` : ''
  const env = (name: string): string => `${delimiter}${name}${delimiter}`
  const invoke = (authArg: string): string =>
    [
      `  ${stdinPrefix}"${env('SystemRoot')}\\System32\\curl.exe" -sS -X POST "http://127.0.0.1:${env('MURCOTT_AGENT_HOOK_PORT')}/hook/${sourceName}" ^`,
      '    --connect-timeout 0.5 --max-time 1.5 ^',
      '    --noproxy "127.0.0.1" ^',
      '    -H "Content-Type: application/x-www-form-urlencoded" ^',
      `    ${authArg} ^`,
      `    --data-urlencode "paneKey=${env('MURCOTT_PANE_KEY')}" ^`,
      `    --data-urlencode "tabId=${env('MURCOTT_TAB_ID')}" ^`,
      `    --data-urlencode "launchToken=${env('MURCOTT_AGENT_LAUNCH_TOKEN')}" ^`,
      `    --data-urlencode "worktreeId=${env('MURCOTT_WORKTREE_ID')}" ^`,
      `    --data-urlencode "env=${env('MURCOTT_AGENT_HOOK_ENV')}" ^`,
      `    --data-urlencode "version=${env('MURCOTT_AGENT_HOOK_VERSION')}" ^`,
      ...extraFormLines.map((line) => `  ${line}`),
      '    --data-urlencode "payload@-" >nul 2>nul'
    ].join('\r\n')
  // Avoid PowerShell startup; qualify curl to prevent repo-local payload interception.
  return [
    'set "MURCOTT_HOOK_CURL_CFG="',
    `if defined MURCOTT_AGENT_HOOK_CURL_CONFIG if exist "${env('MURCOTT_AGENT_HOOK_CURL_CONFIG')}" set "MURCOTT_HOOK_CURL_CFG=${env('MURCOTT_AGENT_HOOK_CURL_CONFIG')}"`,
    'if defined MURCOTT_HOOK_CURL_CFG (',
    invoke(`-K "${env('MURCOTT_HOOK_CURL_CFG')}"`),
    ') else (',
    invoke(`-H "X-Murcott-Agent-Hook-Token: ${env('MURCOTT_AGENT_HOOK_TOKEN')}"`),
    ')'
  ].join('\r\n')
}

// curl.exe avoids PowerShell startup and code-page corruption of UTF-8 payloads.
export function buildWindowsAgentHookCurlPostCommand(source: AgentHookSource): string {
  const invoke = (authArg: string): string =>
    [
      '  "%SystemRoot%\\System32\\curl.exe" -sS -X POST',
      `"http://127.0.0.1:%MURCOTT_AGENT_HOOK_PORT%/hook/${source}"`,
      '--connect-timeout 0.5 --max-time 1.5 --noproxy "127.0.0.1"',
      '-H "Content-Type: application/x-www-form-urlencoded"',
      authArg,
      '--data-urlencode "paneKey=%MURCOTT_PANE_KEY%"',
      '--data-urlencode "tabId=%MURCOTT_TAB_ID%"',
      '--data-urlencode "launchToken=%MURCOTT_AGENT_LAUNCH_TOKEN%"',
      '--data-urlencode "worktreeId=%MURCOTT_WORKTREE_ID%"',
      '--data-urlencode "env=%MURCOTT_AGENT_HOOK_ENV%"',
      '--data-urlencode "version=%MURCOTT_AGENT_HOOK_VERSION%"',
      '--data-urlencode "payload@-"',
      '>nul 2>&1'
    ].join(' ')
  return [
    'set "MURCOTT_HOOK_CURL_CFG="',
    'if defined MURCOTT_AGENT_HOOK_CURL_CONFIG if exist "%MURCOTT_AGENT_HOOK_CURL_CONFIG%" set "MURCOTT_HOOK_CURL_CFG=%MURCOTT_AGENT_HOOK_CURL_CONFIG%"',
    'if defined MURCOTT_HOOK_CURL_CFG (',
    invoke('-K "%MURCOTT_HOOK_CURL_CFG%"'),
    ') else (',
    invoke('-H "X-Murcott-Agent-Hook-Token: %MURCOTT_AGENT_HOOK_TOKEN%"'),
    ')'
  ].join('\r\n')
}
