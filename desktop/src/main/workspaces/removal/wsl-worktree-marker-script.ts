import { quotePosixShell } from '../../../shared/shell/launch/shell-argument-quoting'
import type { RemoveLocalWorktreeMarkerOptions } from './local-worktree-filesystem'

const PARSE_MURCOTT_GITDIR_LINE = [
  'murcott_line=$(LC_ALL=C head -n 1 ./.git)',
  'murcott_line="${murcott_line%"${murcott_line##*[![:space:]]}"}"',
  'case "$murcott_line" in [Gg][Ii][Tt][Dd][Ii][Rr]:*) murcott_gitdir=${murcott_line#*:}; murcott_gitdir="${murcott_gitdir#"${murcott_gitdir%%[![:space:]]*}"}" ;; *) murcott_gitdir="" ;; esac'
].join(' && ')

const VERIFY_MARKER_BATCH_AND_RM = quotePosixShell(
  [
    'murcott_t=$1; murcott_rm=$2; murcott_mid=$3; murcott_sgd=$4; shift 4;',
    '[ "$(LC_ALL=C stat -c \'%F#%d:%i\' -- "$murcott_t" 2>/dev/null)" = "$murcott_rm" ] || exit 4;',
    '[ "$(LC_ALL=C stat -c \'%F#%d:%i\' -- . 2>/dev/null)" = "$murcott_rm" ] || exit 4;',
    "if murcott_m=$(LC_ALL=C stat -c '%F#%d:%i' -- ./.git 2>&1); then",
    "case \"$murcott_m\" in 'regular file#'*|'regular empty file#'*) ;; *) exit 4 ;; esac;",
    '[ "${murcott_m#*#}" = "$murcott_mid" ] || exit 4;',
    'murcott_line=$(LC_ALL=C head -n 1 ./.git) || exit 4;',
    'murcott_line="${murcott_line%"${murcott_line##*[![:space:]]}"}";',
    'case "$murcott_line" in [Gg][Ii][Tt][Dd][Ii][Rr]:*) murcott_gd=${murcott_line#*:}; murcott_gd="${murcott_gd#"${murcott_gd%%[![:space:]]*}"}" ;; *) murcott_gd="" ;; esac;',
    '[ "$murcott_gd" = "$murcott_sgd" ] || exit 4;',
    'LC_ALL=C exec rm -rf -- "$@";',
    "else case \"$murcott_m\" in *': No such file or directory'|*': Not a directory') exit 0 ;; *) printf '%s\\n' \"$murcott_m\" >&2; exit 1 ;; esac; fi"
  ].join(' ')
)

const VERIFY_MARKERLESS_BATCH_AND_RM = quotePosixShell(
  [
    'murcott_t=$1; murcott_rm=$2; shift 2;',
    '[ "$(LC_ALL=C stat -c \'%F#%d:%i\' -- "$murcott_t" 2>/dev/null)" = "$murcott_rm" ] || exit 4;',
    '[ "$(LC_ALL=C stat -c \'%F#%d:%i\' -- . 2>/dev/null)" = "$murcott_rm" ] || exit 4;',
    "if LC_ALL=C stat -c '%F' -- ./.git >/dev/null 2>&1; then exit 4; fi;",
    'LC_ALL=C exec rm -rf -- "$@"'
  ].join(' ')
)

// Pin the sweep to a subshell cwd verified against murcott_root_meta, re-verify before each rm batch, and exit the subshell before rmdir (#16463).
export function buildWslMarkerLastScript(
  target: string,
  {
    expectedMarker,
    forbidAnyMarker = false,
    expectedRoot,
    requireMarker = false
  }: RemoveLocalWorktreeMarkerOptions
): string {
  const expectedClause = forbidAnyMarker
    ? ' || true'
    : expectedMarker !== undefined
      ? ` || [ "$murcott_gitdir#$murcott_marker_ino" != ${quotePosixShell(expectedMarker)} ]`
      : ''
  const expectedRootClause =
    expectedRoot !== undefined
      ? `if [ "\${murcott_root_meta#*#}" != ${quotePosixShell(expectedRoot)} ]; then exit 4; fi;`
      : ''
  const markerlessBranch = requireMarker
    ? "if LC_ALL=C stat -c '%F' -- ./.git >/dev/null 2>&1; then exit 4; fi;"
    : [
        "if LC_ALL=C stat -c '%F' -- ./.git >/dev/null 2>&1; then exit 4; fi &&",
        `murcott_find_status=0; LC_ALL=C find -P . -mindepth 1 -maxdepth 1 ! -name .git -exec sh -c ${VERIFY_MARKERLESS_BATCH_AND_RM} sh "$murcott_target" "$murcott_root_meta" {} + || murcott_find_status=$?;`,
        'murcott_cur_root=$(LC_ALL=C stat -c \'%F#%d:%i\' -- "$murcott_target") || exit $? &&',
        'case "$murcott_cur_root" in \'directory#\'*) ;; *) echo "Refusing to delete non-directory worktree path" >&2; exit 3 ;; esac &&',
        'if [ "$murcott_cur_root" != "$murcott_root_meta" ]; then exit 4; fi &&',
        "if murcott_after=$(LC_ALL=C stat -c '%F' -- ./.git 2>&1); then exit 4;",
        'else case "$murcott_after" in *\': No such file or directory\'|*\': Not a directory\') if [ "$murcott_find_status" -ne 0 ]; then exit "$murcott_find_status"; fi ;; *) printf \'%s\\n\' "$murcott_after" >&2; exit 1 ;; esac; fi;'
      ].join(' ')
  return [
    `murcott_target=${target};`,
    'murcott_root_meta=$(LC_ALL=C stat -c \'%F#%d:%i\' -- "$murcott_target") || exit $?;',
    'case "$murcott_root_meta" in \'directory#\'*) ;; *) echo "Refusing to delete non-directory worktree path" >&2; exit 3 ;; esac;',
    expectedRootClause,
    '( cd -P -- "$murcott_target" || exit $?;',
    "murcott_pwd_meta=$(LC_ALL=C stat -c '%F#%d:%i' -- .) || exit $?;",
    'if [ "$murcott_pwd_meta" != "$murcott_root_meta" ]; then exit 4; fi;',
    "if murcott_meta=$(LC_ALL=C stat -c '%F#%d:%i#%i' -- ./.git 2>&1); then murcott_has_git=1;",
    "else case \"$murcott_meta\" in *': No such file or directory'|*': Not a directory') murcott_has_git=0 ;; *) printf '%s\\n' \"$murcott_meta\" >&2; exit 1 ;; esac; fi;",
    'if [ "$murcott_has_git" = 1 ]; then',
    "case \"$murcott_meta\" in 'regular file#'*|'regular empty file#'*) ;; *) exit 4 ;; esac &&",
    'murcott_rest=${murcott_meta#*#} && murcott_marker_id=${murcott_rest%#*} && murcott_marker_ino=${murcott_rest#*#} &&',
    `${PARSE_MURCOTT_GITDIR_LINE} &&`,
    `if [ -z "$murcott_gitdir" ]${expectedClause}; then exit 4; fi &&`,
    'murcott_saved_gitdir=$murcott_gitdir &&',
    `murcott_find_status=0; if [ -n "$(LC_ALL=C find -P . -mindepth 1 -maxdepth 1 -name .git -print)" ]; then LC_ALL=C find -P . -mindepth 1 -maxdepth 1 ! -name .git -exec sh -c ${VERIFY_MARKER_BATCH_AND_RM} sh "$murcott_target" "$murcott_root_meta" "$murcott_marker_id" "$murcott_saved_gitdir" {} + || murcott_find_status=$?; else LC_ALL=C find -P . -mindepth 1 -maxdepth 1 \\( ! -iname .git -o ! -samefile ./.git \\) -exec sh -c ${VERIFY_MARKER_BATCH_AND_RM} sh "$murcott_target" "$murcott_root_meta" "$murcott_marker_id" "$murcott_saved_gitdir" {} + || murcott_find_status=$?; fi;`,
    'murcott_cur_root=$(LC_ALL=C stat -c \'%F#%d:%i\' -- "$murcott_target") || exit $? &&',
    'case "$murcott_cur_root" in \'directory#\'*) ;; *) echo "Refusing to delete non-directory worktree path" >&2; exit 3 ;; esac &&',
    'if [ "$murcott_cur_root" != "$murcott_root_meta" ]; then exit 4; fi &&',
    "if murcott_after=$(LC_ALL=C stat -c '%F#%d:%i' -- ./.git 2>&1); then",
    "case \"$murcott_after\" in 'regular file#'*|'regular empty file#'*) ;; *) exit 4 ;; esac &&",
    'if [ "${murcott_after#*#}" != "$murcott_marker_id" ]; then exit 4; fi &&',
    `${PARSE_MURCOTT_GITDIR_LINE} &&`,
    'if [ "$murcott_gitdir" != "$murcott_saved_gitdir" ]; then exit 4; fi &&',
    'if [ "$murcott_find_status" -ne 0 ]; then exit "$murcott_find_status"; fi &&',
    'LC_ALL=C rm -f -- ./.git;',
    'else case "$murcott_after" in *\': No such file or directory\'|*\': Not a directory\') if [ "$murcott_find_status" -ne 0 ]; then exit "$murcott_find_status"; fi ;; *) printf \'%s\\n\' "$murcott_after" >&2; exit 1 ;; esac; fi;',
    'else',
    markerlessBranch,
    'fi ) || exit $?;',
    'murcott_cur_root=$(LC_ALL=C stat -c \'%F#%d:%i\' -- "$murcott_target") || exit $?;',
    'case "$murcott_cur_root" in \'directory#\'*) ;; *) echo "Refusing to delete non-directory worktree path" >&2; exit 3 ;; esac;',
    'if [ "$murcott_cur_root" != "$murcott_root_meta" ]; then exit 4; fi;',
    'if ! LC_ALL=C rmdir -- "$murcott_target"; then',
    'if LC_ALL=C stat -c \'%F\' -- "$murcott_target/.git" >/dev/null 2>&1; then exit 4; fi;',
    'murcott_after_root=$(LC_ALL=C stat -c \'%F#%d:%i\' -- "$murcott_target" 2>/dev/null || true);',
    'if [ -n "$murcott_after_root" ] && [ "$murcott_after_root" != "$murcott_root_meta" ]; then exit 4; fi;',
    'if [ -n "$(LC_ALL=C ls -A -- "$murcott_target" 2>/dev/null)" ]; then exit 5; fi;',
    'exit 1;',
    'fi'
  ]
    .filter(Boolean)
    .join(' ')
}
