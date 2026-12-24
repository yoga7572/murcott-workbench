// Encode only on folder changes; re-send each prompt so a child shell's report cannot stick.
export const BASH_CWD_REPORT_BLOCK = `__murcott_osc133_cwd_report() {
  if [[ -n "\${MSYSTEM:-}" && -z "\${WSL_DISTRO_NAME:-}" ]]; then
    # Virtual MSYS mounts need a native path probe; never publish them as Windows root folders.
    case "$PWD" in /[A-Za-z]|/[A-Za-z]/*|//*) ;; *) return 0 ;; esac
  fi
  if [[ "$PWD" != "\${__murcott_cwd_reported-}" ]]; then
    __murcott_cwd_reported=$PWD
    local LC_ALL=C __murcott_e= __murcott_c __murcott_i
    for (( __murcott_i = 0; __murcott_i < \${#PWD}; __murcott_i++ )); do
      __murcott_c=\${PWD:__murcott_i:1}
      case $__murcott_c in
        [A-Za-z0-9/._~-]) __murcott_e+=$__murcott_c ;;
        *) builtin printf -v __murcott_c '%d' "'$__murcott_c"; builtin printf -v __murcott_c '%%%02X' $(( __murcott_c & 255 )); __murcott_e+=$__murcott_c ;;
      esac
    done
    if [[ -n "\${MSYSTEM:-}" && -z "\${WSL_DISTRO_NAME:-}" && "$__murcott_e" != //* ]]; then
      __murcott_e="/\${__murcott_e:1:1}:/\${__murcott_e:3}"
    fi
    __murcott_cwd_encoded=$__murcott_e
  fi
  builtin printf '\\033]7;file://localhost%s\\007' "\${__murcott_cwd_encoded-}"
}`

export const ZSH_CWD_REPORT_BLOCK = `__murcott_cwd_report() {
  builtin emulate -L zsh
  builtin setopt no_multibyte
  if [[ $PWD != \${__murcott_cwd_reported-} ]]; then
    builtin typeset -g __murcott_cwd_reported=$PWD
    local __murcott_e= __murcott_c __murcott_i
    for (( __murcott_i = 1; __murcott_i <= $#PWD; __murcott_i++ )); do
      __murcott_c=$PWD[__murcott_i]
      case $__murcott_c in
        ([A-Za-z0-9/._~-]) __murcott_e+=$__murcott_c ;;
        (*) builtin printf -v __murcott_c '%d' "'$__murcott_c"; builtin printf -v __murcott_c '%%%02X' $(( __murcott_c & 255 )); __murcott_e+=$__murcott_c ;;
      esac
    done
    builtin typeset -g __murcott_cwd_encoded=$__murcott_e
  fi
  builtin printf '\\033]7;file://localhost%s\\007' "\${__murcott_cwd_encoded-}"
}`
