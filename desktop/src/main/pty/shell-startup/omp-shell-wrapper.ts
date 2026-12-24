// Typed OMP needs Murcott's status extension explicitly; preserve PI_CODING_AGENT_DIR as the user's mutable auth/config/session home.

const OMP_SUBCOMMANDS = [
  '__complete',
  'acp',
  'agents',
  'auth-broker',
  'auth-gateway',
  'bench',
  'commit',
  'completions',
  'config',
  'dry-balance',
  'gallery',
  'grep',
  'grievances',
  'install',
  'join',
  'models',
  'plugin',
  'read',
  'say',
  'search',
  'setup',
  'shell',
  'ssh',
  'stats',
  'tiny-models',
  'token',
  'ttsr',
  'update',
  'usage',
  'worktree',
  'q',
  'wt'
] as const

export function getPosixOmpShellWrapper(): string {
  const subcommands = OMP_SUBCOMMANDS.map((value) => `'${value}'`).join('|')
  return `# Why: OMP does not auto-load Murcott's managed status extension; wrap only
# interactive launch invocations so subcommands such as \`omp config\` keep
# their normal argv shape.
__murcott_omp_should_skip_extension() {
  case "\${1:-}" in
    'help'|'--help'|'-h'|'--version'|'-v') return 0 ;;
    ${subcommands}) return 0 ;;
  esac
  return 1
}
__murcott_omp_cwd_is_usable() {
  local __murcott_physical_cwd
  [[ -x . ]] || return 1
  if [[ -n "\${PWD:-}" && -d "\${PWD:-}" ]]; then
    [[ "\${PWD}" -ef . ]]
  else
    # Why compare the path: shell builtins can print a cached path for a deleted cwd.
    __murcott_physical_cwd="$(builtin pwd -P 2>/dev/null)" || return 1
    [[ -d "$__murcott_physical_cwd" && "$__murcott_physical_cwd" -ef . ]]
  fi
}
__murcott_omp_invoke() {
  local __murcott_use_extension="$1"
  shift
  if [[ $__murcott_use_extension -eq 1 && -n "\${MURCOTT_OMP_STATUS_EXTENSION:-}" && -f "\${MURCOTT_OMP_STATUS_EXTENSION}" ]]; then
    if [[ "\${1:-}" == "launch" ]]; then
      shift
      command omp launch --extension "\${MURCOTT_OMP_STATUS_EXTENSION}" "$@"
    else
      command omp --extension "\${MURCOTT_OMP_STATUS_EXTENSION}" "$@"
    fi
  else
    command omp "$@"
  fi
}
__murcott_omp() {
  local __murcott_use_extension=1
  __murcott_omp_should_skip_extension "\${1:-}" && __murcott_use_extension=0
  if ! __murcott_omp_cwd_is_usable; then
    local __murcott_logical_cwd="\${PWD:-\${MURCOTT_WORKTREE_PATH:-\${MURCOTT_ROOT_PATH:-}}}"
    # Why: a restored shell can retain the deleted directory inode after its path is recreated.
    (
      if [[ -z "$__murcott_logical_cwd" ]]; then
        printf 'Murcott: OMP cannot start because no terminal working directory is available. Open a new terminal in an existing directory.\\n' >&2
        return 1
      fi
      if ! builtin cd -P -- "$__murcott_logical_cwd" 2>/dev/null; then
        printf 'Murcott: OMP cannot access the terminal working directory "%s". Open a new terminal in an existing directory.\\n' "$__murcott_logical_cwd" >&2
        return 1
      fi
      __murcott_omp_invoke "$__murcott_use_extension" "$@"
    )
  else
    __murcott_omp_invoke "$__murcott_use_extension" "$@"
  fi
}
if [[ -n "\${MURCOTT_OMP_STATUS_EXTENSION:-}" ]]; then
  # Why the function reserved word: it suppresses alias expansion of the name, which
  # an \`alias omp\` otherwise rewrites at parse time, aborting the rest of the file.
  function omp { __murcott_omp "$@"; }
fi
`
}

export function getPowerShellOmpShellWrapper(): string {
  const subcommands = OMP_SUBCOMMANDS.map((value) => `'${value}'`).join(', ')
  return `# Why: OMP does not auto-load Murcott's managed status extension; wrap only
# interactive launch invocations so subcommands such as \`omp config\` keep
# their normal argv shape.
function Global:__MurcottOmpShouldSkipExtension {
    param([string]$Name)
    $skip = @("help", "--help", "-h", "--version", "-v") + @(${subcommands})
    return $skip -contains $Name
}
if ($env:MURCOTT_OMP_STATUS_EXTENSION) {
    function Global:omp {
        $murcottUseExtension = -not (__MurcottOmpShouldSkipExtension -Name ([string]($args[0])))
        $murcottStatus = 0
        $murcottCommand = Get-Command omp -CommandType Application,ExternalScript -ErrorAction SilentlyContinue | Select-Object -First 1
        if (-not $murcottCommand) {
            Write-Error "omp executable not found"
            $murcottStatus = 127
        } elseif ($murcottUseExtension -and $env:MURCOTT_OMP_STATUS_EXTENSION -and
            (Test-Path -LiteralPath $env:MURCOTT_OMP_STATUS_EXTENSION)) {
            if ($args.Count -gt 0 -and $args[0] -eq "launch") {
                $murcottLaunchArgs = @($args | Select-Object -Skip 1)
                & $murcottCommand.Source launch --extension $env:MURCOTT_OMP_STATUS_EXTENSION @murcottLaunchArgs
            } else {
                & $murcottCommand.Source --extension $env:MURCOTT_OMP_STATUS_EXTENSION @args
            }
            $murcottStatus = $LASTEXITCODE
        } else {
            & $murcottCommand.Source @args
            $murcottStatus = $LASTEXITCODE
        }

        $global:LASTEXITCODE = $murcottStatus
    }
}
`
}
