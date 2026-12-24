import type { AgentHookSource } from '../../../../shared/agent-hook-listener/transport/agent-hook-relay'
import { MURCOTT_HOOK_RAW_JSON_TRANSPORT } from '../../../../shared/agent-hook-listener/configuration/agent-hook-types'
import { AGENT_HOOK_METADATA_CACHE_DIR } from '../../../../shared/agent-hook-listener/transport/agent-hook-spool'
import {
  escapeCurlConfigValueLines,
  posixCurlCommand,
  resolveCurlFdLine,
  resolveEndpointCurlConfigLines
} from './posix-hook-curl-config'

export {
  buildPosixFormHookPostCommand,
  posixCurlCommand,
  type PosixFormHookPostOptions
} from './posix-hook-curl-config'

const PACK_HOOK_METADATA = `printf '%s\\037%s\\037%s\\037%s\\037%s\\037%s' "$MURCOTT_PANE_KEY" "$MURCOTT_TAB_ID" "$MURCOTT_AGENT_LAUNCH_TOKEN" "$MURCOTT_WORKTREE_ID" "$MURCOTT_AGENT_HOOK_ENV" "$MURCOTT_AGENT_HOOK_VERSION" | base64 | tr -d '\\n'`

/** Defines the pane's file in the endpoint's metadata cache: `murcott_hook_cache_file` names it,
 *  `murcott_hook_cache_read` reads its two lines (packed header, agent process) and `murcott_hook_cache_write`
 *  replaces it; and `murcott_hook_pack_metadata`, which reuses the packed header and sibling `.curl` config
 *  while every input matches. */
export function buildPosixHookMetadataCacheLines(): string[] {
  return [
    'murcott_hook_cache_file() {',
    '  murcott_hook_cache_path=',
    // A stale variable must not create state for an absent Murcott installation.
    '  [ -r "${MURCOTT_AGENT_HOOK_ENDPOINT:-}" ] || return 1',
    '  murcott_hook_cache_id=$MURCOTT_PANE_KEY',
    // Name it like the spool file, which may sit on a Windows drive under WSL.
    '  while :; do case "$murcott_hook_cache_id" in *[/:]*) murcott_hook_cache_id="${murcott_hook_cache_id%%[/:]*}_${murcott_hook_cache_id#*[/:]}" ;; *) break ;; esac; done',
    `  murcott_hook_cache_path="\${MURCOTT_AGENT_HOOK_ENDPOINT%/*}/${AGENT_HOOK_METADATA_CACHE_DIR}/pane-$murcott_hook_cache_id"`,
    '}',
    // Older scripts read only the first line, and rewrite the file without the second.
    'murcott_hook_cache_read() {',
    '  murcott_hook_cache_line= murcott_hook_cache_agent=',
    '  [ -r "$murcott_hook_cache_path" ] || return 0',
    '  { IFS= read -r murcott_hook_cache_line; IFS= read -r murcott_hook_cache_agent; } 2>/dev/null < "$murcott_hook_cache_path"',
    '}',
    'murcott_hook_cache_write() {',
    '  [ -d "${1%/*}" ] || mkdir -m 700 "${1%/*}" 2>/dev/null || return 0',
    '  umask 077',
    // Rename so a concurrent event never reads half a line; a failed write must not leave the old lines.
    // `true`, not `:`: a failed redirect on a special builtin exits a POSIX shell.
    `  printf '%s\\n' "$2" \${3:+"$3"} 2>/dev/null > "$1.$$" && mv -f "$1.$$" "$1" 2>/dev/null || { true 2>/dev/null > "$1"; [ ! -e "$1.$$" ] || rm -f "$1.$$" 2>/dev/null; }`,
    '}',
    'murcott_hook_meta_curl_write() {',
    '  [ -d "${1%/*}" ] || mkdir -m 700 "${1%/*}" 2>/dev/null || return 1',
    '  umask 077',
    // Keep packed metadata (which embeds launchToken) in an owner-only curl config off argv.
    `  printf 'header = "X-Murcott-Agent-Hook-Meta: %s"\\n' "$2" 2>/dev/null > "$1.curl.$$" && mv -f "$1.curl.$$" "$1.curl" 2>/dev/null || { rm -f "$1.curl" "$1.curl.$$" 2>/dev/null; return 1; }`,
    '}',
    'murcott_hook_pack_metadata() {',
    // Length prefixes keep different inputs from forming the same key.
    '  murcott_hook_meta_key="${#MURCOTT_PANE_KEY}:$MURCOTT_PANE_KEY ${#MURCOTT_TAB_ID}:$MURCOTT_TAB_ID ${#MURCOTT_AGENT_LAUNCH_TOKEN}:$MURCOTT_AGENT_LAUNCH_TOKEN ${#MURCOTT_WORKTREE_ID}:$MURCOTT_WORKTREE_ID ${#MURCOTT_AGENT_HOOK_ENV}:$MURCOTT_AGENT_HOOK_ENV ${#MURCOTT_AGENT_HOOK_VERSION}:$MURCOTT_AGENT_HOOK_VERSION"',
    '  murcott_hook_meta_file= murcott_hook_meta_curl= murcott_hook_cache_agent=',
    '  if murcott_hook_cache_file; then',
    '    murcott_hook_meta_file=$murcott_hook_cache_path',
    '    murcott_hook_cache_read',
    '    murcott_hook_metadata=${murcott_hook_cache_line%% *}',
    '    if [ -n "$murcott_hook_metadata" ] && [ "${murcott_hook_cache_line#* }" = "$murcott_hook_meta_key" ]; then',
    '      murcott_hook_meta_curl_line=',
    '      [ ! -r "$murcott_hook_meta_file.curl" ] || { IFS= read -r murcott_hook_meta_curl_line; } 2>/dev/null < "$murcott_hook_meta_file.curl"',
    '      if [ "$murcott_hook_meta_curl_line" = "header = \\"X-Murcott-Agent-Hook-Meta: $murcott_hook_metadata\\"" ] || murcott_hook_meta_curl_write "$murcott_hook_meta_file" "$murcott_hook_metadata"; then',
    '        murcott_hook_meta_curl="$murcott_hook_meta_file.curl"',
    '      fi',
    '      return 0',
    '    fi',
    '  fi',
    `  murcott_hook_metadata=$(${PACK_HOOK_METADATA}) && [ -n "$murcott_hook_metadata" ] || return 1`,
    '  if [ -n "$murcott_hook_meta_file" ]; then',
    // Write .curl before the cache key so a concurrent hit on the new key never observes an older .curl.
    '    if murcott_hook_meta_curl_write "$murcott_hook_meta_file" "$murcott_hook_metadata"; then',
    '      murcott_hook_meta_curl="$murcott_hook_meta_file.curl"',
    '    fi',
    '    murcott_hook_cache_write "$murcott_hook_meta_file" "$murcott_hook_metadata $murcott_hook_meta_key" "$murcott_hook_cache_agent"',
    '  fi',
    '  return 0',
    '}'
  ]
}

type PosixAgentHookPostOptions = {
  curlCommand?: string
  indent?: string
  decisionHeaderVar?: string
  /** Take the header from `buildPosixHookMetadataCacheLines` instead of packing it every event. */
  cachedMetadata?: boolean
  /** Convert -K config paths via wslpath when curlCommand may resolve to Windows curl.exe under WSL. */
  windowsCurlFallback?: boolean
}

export function buildPosixAgentHookPostCommand(
  source: AgentHookSource,
  options: PosixAgentHookPostOptions = {}
): string[] {
  const rawCurlCommand = options.curlCommand ?? 'curl'
  const curlCommand = posixCurlCommand(rawCurlCommand)
  const indent = options.indent ?? '  '
  // Only Claude's and Codex's scripts capture this; the host checks the attachment before trusting it.
  const tmux = source === 'claude' || source === 'codex'
  // Names the decision format the script prints; absent, Murcott never waits on plugins.
  const decisionLine = options.decisionHeaderVar
    ? `-H "X-Murcott-Hook-Decision: \${${options.decisionHeaderVar}:-}" \\`
    : null
  const url = `"http://127.0.0.1:\${MURCOTT_AGENT_HOOK_PORT}/hook/${source}"`
  const packMetadata = options.cachedMetadata
    ? ['  murcott_hook_pack_metadata && {']
    : [
        `  murcott_hook_metadata=$(${PACK_HOOK_METADATA}) &&`,
        '  [ -n "$murcott_hook_metadata" ] && {'
      ]

  const rawJsonInvoke = (
    cfgFlags: readonly string[],
    lineIndent: string,
    prefix = '',
    suffix = ''
  ): string[] => [
    `${lineIndent}${prefix}printf '%s' "$payload" | ${curlCommand} -sS -X POST ${url} \\`,
    `${lineIndent}${indent}--connect-timeout "\${connect_timeout:-0.5}" --max-time "\${max_time:-1.5}" \\`,
    `${lineIndent}${indent}--noproxy "127.0.0.1" \\`,
    ...cfgFlags.map((flag) => `${lineIndent}${indent}${flag} \\`),
    `${lineIndent}${indent}-H "Content-Type: application/json" \\`,
    `${lineIndent}${indent}-H "X-Murcott-Agent-Hook-Meta-Encoding: base64" \\`,
    `${lineIndent}${indent}-H "X-Murcott-Agent-Process: \${murcott_agent_process:-}" \\`,
    ...(tmux ? [`${lineIndent}${indent}-H "X-Murcott-Tmux-Pane: \${murcott_tmux_pane:-}" \\`] : []),
    ...(decisionLine ? [`${lineIndent}${indent}${decisionLine}`] : []),
    `${lineIndent}${indent}--data-binary @-${suffix}`
  ]

  const formInvoke = (
    cfgFlags: readonly string[],
    lineIndent: string,
    prefix = '',
    suffix = ''
  ): string[] => [
    `${lineIndent}${prefix}printf '%s' "$payload" | ${curlCommand} -sS -X POST ${url} \\`,
    `${lineIndent}${indent}--connect-timeout "\${connect_timeout:-0.5}" --max-time "\${max_time:-1.5}" \\`,
    `${lineIndent}${indent}--noproxy "127.0.0.1" \\`,
    ...cfgFlags.map((flag) => `${lineIndent}${indent}${flag} \\`),
    `${lineIndent}${indent}-H "Content-Type: application/x-www-form-urlencoded" \\`,
    ...(decisionLine ? [`${lineIndent}${indent}${decisionLine}`] : []),
    `${lineIndent}${indent}--data-urlencode "paneKey=\${MURCOTT_PANE_KEY}" \\`,
    `${lineIndent}${indent}--data-urlencode "tabId=\${MURCOTT_TAB_ID}" \\`,
    `${lineIndent}${indent}--data-urlencode "worktreeId=\${MURCOTT_WORKTREE_ID}" \\`,
    `${lineIndent}${indent}--data-urlencode "env=\${MURCOTT_AGENT_HOOK_ENV}" \\`,
    `${lineIndent}${indent}--data-urlencode "version=\${MURCOTT_AGENT_HOOK_VERSION}" \\`,
    `${lineIndent}${indent}--data-urlencode "agentProcess=\${murcott_agent_process:-}" \\`,
    ...(tmux
      ? [`${lineIndent}${indent}--data-urlencode "tmuxPane=\${murcott_tmux_pane:-}" \\`]
      : []),
    `${lineIndent}${indent}--data-urlencode "payload@-"${suffix}`
  ]

  const rawJsonWindowsBranch = options.windowsCurlFallback
    ? [
        `    case ${rawCurlCommand} in`,
        '      (*.exe)',
        '        murcott_win_tok_cfg= murcott_win_meta_cfg= murcott_win_tmp_cfg=',
        '        [ -z "$murcott_hook_token_cfg" ] || murcott_win_tok_cfg=$(wslpath -w "$murcott_hook_token_cfg" 2>/dev/null || true)',
        '        [ -z "${murcott_hook_meta_curl:-}" ] || [ ! -r "$murcott_hook_meta_curl" ] || murcott_win_meta_cfg=$(wslpath -w "$murcott_hook_meta_curl" 2>/dev/null || true)',
        '        if [ -n "$murcott_win_tok_cfg" ] && [ -n "$murcott_win_meta_cfg" ]; then',
        ...rawJsonInvoke(['-K "$murcott_win_tok_cfg"', '-K "$murcott_win_meta_cfg"'], '          '),
        '        else',
        ...escapeCurlConfigValueLines(
          'murcott_curl_tok',
          '"$MURCOTT_AGENT_HOOK_TOKEN"',
          '          '
        ),
        '          umask 077',
        '          murcott_win_tmp_cfg=$(mktemp "${TMPDIR:-/tmp}/.murcott-hook-curl.XXXXXX" 2>/dev/null) &&',
        `          printf 'header = "X-Murcott-Agent-Hook-Token: %s"\\nheader = "X-Murcott-Agent-Hook-Meta: %s"\\n' "$murcott_curl_tok" "$murcott_hook_metadata" > "$murcott_win_tmp_cfg" 2>/dev/null &&`,
        '          murcott_win_tmp_path=$(wslpath -w "$murcott_win_tmp_cfg" 2>/dev/null) &&',
        ...rawJsonInvoke(['-K "$murcott_win_tmp_path"'], '          '),
        '          murcott_win_rc=$?',
        '          [ -z "$murcott_win_tmp_cfg" ] || rm -f "$murcott_win_tmp_cfg" 2>/dev/null || :',
        '          (exit "$murcott_win_rc")',
        '        fi',
        '        ;;',
        '      (*)'
      ]
    : []

  const rawJsonPosixIndent = options.windowsCurlFallback ? '        ' : '    '
  const rawJsonPosixBody = options.cachedMetadata
    ? [
        `${rawJsonPosixIndent}if [ -n "$murcott_hook_token_cfg" ] && [ -n "\${murcott_hook_meta_curl:-}" ] && [ -r "$murcott_hook_meta_curl" ]; then`,
        ...rawJsonInvoke(
          ['-K "$murcott_hook_token_cfg"', '-K "$murcott_hook_meta_curl"'],
          `${rawJsonPosixIndent}  `
        ),
        `${rawJsonPosixIndent}else`,
        resolveCurlFdLine(`${rawJsonPosixIndent}  `),
        ...escapeCurlConfigValueLines(
          'murcott_curl_tok',
          '"$MURCOTT_AGENT_HOOK_TOKEN"',
          `${rawJsonPosixIndent}  `
        ),
        ...rawJsonInvoke(
          ['-K "$murcott_curl_fd"'],
          `${rawJsonPosixIndent}  `,
          `printf 'header = "X-Murcott-Agent-Hook-Token: %s"\\nheader = "X-Murcott-Agent-Hook-Meta: %s"\\n' "$murcott_curl_tok" "$murcott_hook_metadata" | { `,
          '; } 3<&0'
        ),
        `${rawJsonPosixIndent}fi`
      ]
    : [
        resolveCurlFdLine(rawJsonPosixIndent),
        ...escapeCurlConfigValueLines(
          'murcott_curl_tok',
          '"$MURCOTT_AGENT_HOOK_TOKEN"',
          rawJsonPosixIndent
        ),
        ...rawJsonInvoke(
          ['-K "$murcott_curl_fd"'],
          rawJsonPosixIndent,
          `printf 'header = "X-Murcott-Agent-Hook-Token: %s"\\nheader = "X-Murcott-Agent-Hook-Meta: %s"\\n' "$murcott_curl_tok" "$murcott_hook_metadata" | { `,
          '; } 3<&0'
        )
      ]

  const formWindowsBranch = options.windowsCurlFallback
    ? [
        `  case ${rawCurlCommand} in`,
        '    (*.exe)',
        ...escapeCurlConfigValueLines('murcott_curl_tok', '"$MURCOTT_AGENT_HOOK_TOKEN"', '      '),
        ...escapeCurlConfigValueLines(
          'murcott_curl_launch',
          '"${MURCOTT_AGENT_LAUNCH_TOKEN:-}"',
          '      '
        ),
        '      umask 077',
        '      murcott_win_tmp_cfg=$(mktemp "${TMPDIR:-/tmp}/.murcott-hook-curl.XXXXXX" 2>/dev/null) &&',
        `      printf 'header = "X-Murcott-Agent-Hook-Token: %s"\\ndata-urlencode = "launchToken=%s"\\n' "$murcott_curl_tok" "$murcott_curl_launch" > "$murcott_win_tmp_cfg" 2>/dev/null &&`,
        '      murcott_win_tmp_path=$(wslpath -w "$murcott_win_tmp_cfg" 2>/dev/null) &&',
        ...formInvoke(['-K "$murcott_win_tmp_path"'], '      '),
        '      murcott_win_rc=$?',
        '      [ -z "$murcott_win_tmp_cfg" ] || rm -f "$murcott_win_tmp_cfg" 2>/dev/null || :',
        '      (exit "$murcott_win_rc")',
        '      ;;',
        '    (*)'
      ]
    : []

  const formPosixIndent = options.windowsCurlFallback ? '      ' : '  '
  const formPosixBody = [
    resolveCurlFdLine(formPosixIndent),
    ...escapeCurlConfigValueLines(
      'murcott_curl_tok',
      '"$MURCOTT_AGENT_HOOK_TOKEN"',
      formPosixIndent
    ),
    ...escapeCurlConfigValueLines(
      'murcott_curl_launch',
      '"${MURCOTT_AGENT_LAUNCH_TOKEN:-}"',
      formPosixIndent
    ),
    ...formInvoke(
      ['-K "$murcott_curl_fd"'],
      formPosixIndent,
      `printf 'header = "X-Murcott-Agent-Hook-Token: %s"\\ndata-urlencode = "launchToken=%s"\\n' "$murcott_curl_tok" "$murcott_curl_launch" | { `,
      '; } 3<&0'
    )
  ]

  return [
    `if [ "\${MURCOTT_AGENT_HOOK_TRANSPORT:-}" = "${MURCOTT_HOOK_RAW_JSON_TRANSPORT}" ] && command -v base64 >/dev/null 2>&1 && command -v tr >/dev/null 2>&1; then`,
    ...packMetadata,
    ...(options.cachedMetadata || options.windowsCurlFallback
      ? resolveEndpointCurlConfigLines('    ')
      : []),
    ...rawJsonWindowsBranch,
    ...rawJsonPosixBody,
    ...(options.windowsCurlFallback ? ['        ;;', '    esac'] : []),
    '  }',
    'else',
    ...formWindowsBranch,
    ...formPosixBody,
    ...(options.windowsCurlFallback ? ['      ;;', '  esac'] : []),
    'fi'
  ]
}
