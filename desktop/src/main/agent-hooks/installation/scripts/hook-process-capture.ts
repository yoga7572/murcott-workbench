/** Capture before Murcott inserts its managed-script shell. */
export const HOOK_PARENT_CAPTURE =
  'MURCOTT_HOOK_AGENT_PID="${PPID:-}"; export MURCOTT_HOOK_AGENT_PID; '

const DARWIN_PS_CAPTURE = [
  '    murcott_agent_cmdline=$(exec /bin/ps -p "$murcott_agent_pid" -o ppid=,args= 2>/dev/null)',
  '    murcott_agent_cmdline=${murcott_agent_cmdline#"${murcott_agent_cmdline%%[! ]*}"}',
  '    murcott_agent_ppid=${murcott_agent_cmdline%% *}',
  '    murcott_agent_cmdline=${murcott_agent_cmdline#* }',
  '    murcott_agent_cmdline=${murcott_agent_cmdline#"${murcott_agent_cmdline%%[! ]*}"}',
  // Match the shell on argv[0] only: an agent's prompt in its args can quote this wrapper.
  '    case "${murcott_agent_cmdline%% *}" in sh|*/sh|dash|*/dash|bash|*/bash|zsh|*/zsh)',
  '      case "$murcott_agent_cmdline" in *MURCOTT_HOOK_AGENT_PID=*)',
  '        case "$murcott_agent_ppid" in ""|0|1|*[!0-9]*) ;; *) murcott_agent_pid=$murcott_agent_ppid ;; esac ;; esac ;; esac',
  // Match the host probe's timezone when comparing local-time lstart strings.
  '    murcott_agent_start=$(TZ=UTC0 LC_ALL=C exec /bin/ps -p "$murcott_agent_pid" -o lstart= 2>/dev/null)',
  '    murcott_agent_start=${murcott_agent_start#"${murcott_agent_start%%[! ]*}"}',
  '    murcott_agent_start=${murcott_agent_start%"${murcott_agent_start##*[! ]}"}',
  '    [ -z "$murcott_agent_start" ] || murcott_agent_process="{\\"pid\\":$murcott_agent_pid,\\"platform\\":\\"darwin\\",\\"startTime\\":\\"$murcott_agent_start\\"}"'
]

/** Linux reads /proc; macOS needs ps. With `reuseOnToolEvents`, a tool event (`murcott_hook_tool_event`, set by
 *  the hook script) takes the pane's last ps answer for the same PID and launch; every other event asks ps
 *  again (Claude sends SessionStart first and Antigravity sends PreInvocation first), so a reused PID never
 *  inherits an old answer. Needs `buildPosixHookMetadataCacheLines` first. */
export function buildHookProcessCapture(
  options: { reuseOnToolEvents?: boolean; createCacheFile?: boolean } = {}
): string[] {
  const writeGuard = options.createCacheFile
    ? '[ -z "$murcott_agent_cache" ] || { [ ! -f "$murcott_agent_cache" ] && [ -z "$murcott_agent_record" ]; }'
    : '[ ! -f "$murcott_agent_cache" ]'
  const darwin = options.reuseOnToolEvents
    ? [
        '    murcott_agent_cache= murcott_agent_cached= murcott_agent_header= murcott_agent_key="$murcott_agent_pid ${#MURCOTT_AGENT_LAUNCH_TOKEN}:${MURCOTT_AGENT_LAUNCH_TOKEN:-}"',
        // The pane's header cache file holds the record as its second line.
        '    if murcott_hook_cache_file; then',
        '      murcott_agent_cache=$murcott_hook_cache_path',
        '      murcott_hook_cache_read',
        '      murcott_agent_header=$murcott_hook_cache_line murcott_agent_cached=$murcott_hook_cache_agent',
        '    fi',
        `    case "\${murcott_hook_tool_event:-}:$murcott_agent_cached" in "1:$murcott_agent_key {\\"pid\\":$murcott_agent_pid,\\"platform\\":\\"darwin\\",\\"startTime\\":\\""?*'"}') murcott_agent_process=\${murcott_agent_cached#"$murcott_agent_key "} ;; esac`,
        '    if [ -z "$murcott_agent_process" ]; then',
        ...DARWIN_PS_CAPTURE.map((line) => `  ${line}`),
        // Only the hook's own caller (an unwrapped shell's PID is new on every run), and never over another
        // live agent sharing the pane, which would evict it on every switch.
        '      murcott_agent_owner=${murcott_agent_cached%% *}',
        '      case "$murcott_agent_owner" in ""|*[!0-9]*|"$murcott_agent_pid") ;; *) ! kill -0 "$murcott_agent_owner" 2>/dev/null || murcott_agent_cache= ;; esac',
        // A failed ps empties the record, so a later tool event can't reuse another process's answer.
        '      murcott_agent_record=${murcott_agent_process:+"$murcott_agent_key $murcott_agent_process"}',
        `      ${writeGuard} || [ "$murcott_agent_pid" != "\${MURCOTT_HOOK_AGENT_PID:-}" ] || [ "$murcott_agent_cached" = "$murcott_agent_record" ] || murcott_hook_cache_write "$murcott_agent_cache" "$murcott_agent_header" "$murcott_agent_record"`,
        '    fi'
      ]
    : DARWIN_PS_CAPTURE
  return [
    'murcott_agent_process= murcott_agent_pid="${MURCOTT_HOOK_AGENT_PID:-}"',
    // Field 2 after the command name is ppid; field 20 is the start time in clock ticks since boot.
    'murcott_agent_stat_fields() { murcott_agent_ppid=${2-}; murcott_agent_start=${20-}; }',
    '[ -z "${MURCOTT_PANE_KEY:-}" ] || case "$murcott_agent_pid" in ""|*[!0-9]*) ;; *)',
    '  if [ -r "/proc/$murcott_agent_pid/stat" ]; then',
    '    murcott_agent_stat= murcott_agent_line= murcott_agent_boot= murcott_agent_start= murcott_agent_ppid= murcott_agent_cmdline=',
    // Read to EOF: a command name may contain a newline, and the strip below takes the last ") ".
    '    while IFS= read -r murcott_agent_line || [ -n "$murcott_agent_line" ]; do murcott_agent_stat="$murcott_agent_stat$murcott_agent_line "; murcott_agent_line=; done 2>/dev/null < "/proc/$murcott_agent_pid/stat"',
    '    murcott_agent_stat_fields ${murcott_agent_stat##*) }',
    // agy runs hooks via `sh -c`; a shell that forks for it leaves $PPID on that short-lived wrapper.
    '    case "${murcott_agent_stat%%) *}" in *" (sh"|*" (dash"|*" (bash"|*" (zsh")',
    '      while IFS= read -r murcott_agent_line || [ -n "$murcott_agent_line" ]; do murcott_agent_cmdline="$murcott_agent_cmdline$murcott_agent_line "; murcott_agent_line=; done 2>/dev/null < "/proc/$murcott_agent_pid/cmdline"',
    '      case "$murcott_agent_cmdline" in *MURCOTT_HOOK_AGENT_PID=*)',
    '        case "$murcott_agent_ppid" in ""|0|1|*[!0-9]*) ;; *)',
    '          if [ -r "/proc/$murcott_agent_ppid/stat" ]; then',
    '            murcott_agent_pid=$murcott_agent_ppid murcott_agent_stat= murcott_agent_line= murcott_agent_start=',
    '            while IFS= read -r murcott_agent_line || [ -n "$murcott_agent_line" ]; do murcott_agent_stat="$murcott_agent_stat$murcott_agent_line "; murcott_agent_line=; done 2>/dev/null < "/proc/$murcott_agent_pid/stat"',
    '            murcott_agent_stat_fields ${murcott_agent_stat##*) }',
    '          fi ;; esac ;; esac ;; esac',
    '    IFS= read -r murcott_agent_boot 2>/dev/null < /proc/sys/kernel/random/boot_id',
    '    case "$murcott_agent_start" in ""|*[!0-9]*) ;; *)',
    '      [ -z "$murcott_agent_boot" ] || murcott_agent_process="{\\"pid\\":$murcott_agent_pid,\\"platform\\":\\"linux\\",\\"startTime\\":\\"$murcott_agent_boot:$murcott_agent_start\\"}" ;; esac',
    // Bash sets OSTYPE on macOS; other shells still ask uname.
    '  elif case "${OSTYPE-}" in darwin*) ;; *) [ "$(uname -s 2>/dev/null)" = Darwin ] ;; esac; then',
    ...darwin,
    '  fi ;;',
    'esac',
    ...buildHookTmuxPaneCapture()
  ]
}

/** A tmux pane's own server, socket and pane id: a hook from inside tmux names a conversation its
 *  server, not the Murcott pane, keeps alive; also a lookup hint for the host's attachment check. */
export function buildHookTmuxPaneCapture(): string[] {
  return [
    'murcott_tmux_pane=',
    'case "${TMUX_PANE:-}" in %[0-9]*) [ -z "${TMUX:-}" ] || murcott_tmux_pane="$TMUX_PANE ${TMUX%,*,*}" ;; esac',
    '[ "$murcott_tmux_pane" != "${MURCOTT_INHERITED_TMUX:-}" ] || murcott_tmux_pane='
  ]
}
