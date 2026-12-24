import { MURCOTTD_BUN_RUNTIME_FILENAME } from '../../../shared/remote-runtime/murcottd-distribution/murcottd-artifacts'
import { PRIMARY_RUNTIME_METADATA_FILE } from '../../../shared/remote-runtime/bootstrap/runtime-bootstrap'
import { E2EE_KEYPAIR_FILENAME } from '../../../shared/remote-runtime/host-store/runtime-e2ee-keypair-file'
import { quotePosixShell } from '../../../shared/shell/launch/shell-argument-quoting'
import type { RemoteHostPlatform } from '../../ssh/remote-host/ssh-remote-platform'
import { MURCOTTD_LOCK_FILE_NAME } from '../../murcottd/instance-lock/murcottd-instance-lock'
import { HOST_INSTALLATION_FILENAME } from '../../runtime/hosts/platform-probe/host-descriptor'
import { DEVICE_REGISTRY_FILENAME } from '../../runtime/rpc/server/pairing/mobile-pairing-files'
import {
  MURCOTTD_LAUNCH_MACHINE_COMMAND,
  MURCOTTD_PID_FILENAME,
  MURCOTTD_PID_MACHINE_FILENAME,
  MURCOTTD_READINESS_MAX_BYTES,
  POSIX_NO_SUCH_PROCESS_CASE,
  posixProcessAliveShellFunction,
  posixProcessArgsShellFunction
} from './murcottd-remote-host-support'
import { posixCurrentBootIdentityAssignment } from './remote-install-lock-boot-identity'
import { posixEndedPidNamespaceShellFunction } from './murcottd-ended-pid-namespace-shell'
import { posixLaunchMutexOwnerGoneFunction } from './murcottd-launch-mutex-owner'
import {
  MURCOTTD_PROBE_ANSWERS,
  posixRelaunchProbeVerdictCases
} from './murcottd-relaunch-probe-verdict'

// A slot's PID marker can be empty or garbled after a crash; these shell pieces write it safely and judge it fail-closed (#51014).

/** Shell that records `value` at `path` via temp file and rename, so an interrupted write leaves no empty marker. */
export function writeMurcottdPidAtomicallyCommand(value: string, path: string): string {
  return `{ echo ${value} > "${path}.tmp.$$" && mv -f "${path}.tmp.$$" "${path}" || { rm -f "${path}.tmp.$$"; false; }; }`
}

/** Defines `murcottd_slot_busy L S [B]` (0 another process's argv names an entry, 1 none, 2 unprovable) and `murcottd_unnamed`. */
export function posixSlotProcessScanShellFunction(): string {
  // The glob expands before this shell forks a reader, so only $$ and $PPID can be the probe.
  // A listed process whose argv cannot be read may run the slot, so it is unprovable, not absent.
  const viaProc =
    'for murcottd_sp in /proc/[0-9]*; do murcottd_sp=${murcottd_sp#/proc/}; ' +
    '{ [ "$murcottd_sp" = "$$" ] || [ "$murcottd_sp" = "$PPID" ]; } && continue; ' +
    'murcottd_sa=$(tr "\\000" " " 2>/dev/null < "/proc/$murcottd_sp/cmdline") || ' +
    '{ [ -e "/proc/$murcottd_sp" ] && return 2; continue; }; ' +
    'case "$murcottd_sa" in *"$1"* | *"$2"*) return 0;; esac; ' +
    // Standalone Bun slots also run BUN_BE_BUN children (detached PTY daemon, CLI); match the server flag.
    'if [ -n "$3" ]; then case "$murcottd_sa" in *"$3 --json"*) return 0;; esac; fi; done; return 1;'
  // A subshell that has not exec'd ps yet carries this shell's argv, so skip this shell's children.
  // The match is printed, not exited on, so no shell's last-pipeline-stage semantics matter.
  const viaPs =
    'murcottd_sl=$(ps -A -ww -o pid= -o ppid= -o args= 2>/dev/null) && [ -n "$murcottd_sl" ] || return 2; ' +
    'murcottd_sm=$(printf "%s\\n" "$murcottd_sl" | while read -r murcottd_sp murcottd_spp murcottd_sa; do ' +
    '{ [ "$murcottd_sp" = "$$" ] || [ "$murcottd_sp" = "$PPID" ] || [ "$murcottd_spp" = "$$" ]; } && continue; ' +
    // The leading "(" keeps older bash parsers from closing $( at the pattern's ")".
    'case "$murcottd_sa" in (*"$1"* | *"$2"*) echo busy; break;; esac; ' +
    'if [ -n "$3" ]; then case "$murcottd_sa" in (*"$3 --json"*) echo busy; break;; esac; fi; done); ' +
    '[ -n "$murcottd_sm" ] && return 0; return 1;'
  return (
    `murcottd_slot_busy() { if [ -r /proc/self/cmdline ]; then ${viaProc} fi; ${viaPs} }; ` +
    // A marker naming no PID is stale only when no process runs this slot.
    'murcottd_unnamed() { murcottd_slot_busy "$murcottd_launcher" "$murcottd_server" "$murcottd_standalone"; ' +
    'case $? in 1) echo DEAD;; *) echo UNKNOWN;; esac; };'
  )
}

/** Marker line printed before the incumbent PID when a launch reuses an already-running slot process (#59592). */
export const MURCOTTD_LAUNCH_REUSED_MARKER = 'MURCOTTD_LAUNCH_REUSED'
/** Marker line printed before exiting nonzero when the launch guard aborts before spawning any process (#59592). */
export const MURCOTTD_LAUNCH_BLOCKED_MARKER = 'MURCOTTD_LAUNCH_BLOCKED'
/** Key of the line after that marker naming the refusing check, a short code that `describeMurcottdLaunchBlocked` spells out. */
export const MURCOTTD_LAUNCH_BLOCKED_REASON_KEY = 'MURCOTTD_LAUNCH_BLOCKED_REASON'
/** Marker line printed immediately after this launch attempt spawns a candidate process (#59592). */
export const MURCOTTD_LAUNCH_SPAWNED_MARKER = 'MURCOTTD_LAUNCH_SPAWNED'

/** Defines `murcottd_matches_args ARGS` verifying strict server argv boundaries (never shells or probes mentioning the path). */
export function posixSlotServerArgsMatchShellFunction(): string {
  return (
    'murcottd_matches_args() { murcottd_s=$1; ' +
    'while :; do case "$murcottd_s" in " "* | "\t"*) murcottd_s=${murcottd_s#?} ;; *) break ;; esac; done; ' +
    '[ -n "$murcottd_s" ] || return 1; ' +
    'for murcottd_f in --json --bind --port; do ' +
    'case "$murcottd_s" in "$murcottd_standalone $murcottd_f" | "$murcottd_standalone $murcottd_f "*) return 0 ;; esac; done; ' +
    'murcottd_pre=; ' +
    'for murcottd_e in "$murcottd_launcher" "$murcottd_server"; do for murcottd_f in --json --bind --port; do ' +
    'case "$murcottd_s" in *" $murcottd_e $murcottd_f" | *" $murcottd_e $murcottd_f "*) murcottd_pre=${murcottd_s%%" $murcottd_e $murcottd_f"*}; break 2 ;; esac; done; done; ' +
    '[ -n "$murcottd_pre" ] || return 1; ' +
    // Strip trailing runtime --flags from the end so paths containing " -- " (e.g. "/home/dev -- work/.../node") stay intact.
    'murcottd_rt=$murcottd_pre; while :; do case "$murcottd_rt" in ' +
    '*" --"*) murcottd_tail=${murcottd_rt##*" "}; case "$murcottd_tail" in ' +
    '--*) case "$murcottd_tail" in */* | *\'"\'* | *"\'"* | *";"* | *"*"* | *"?"* | *"["*) break ;; ' +
    '*) murcottd_rt=${murcottd_rt%" $murcottd_tail"} ;; esac ;; *) break ;; esac ;; *) break ;; esac; done; ' +
    'case "$murcottd_rt" in "") return 1 ;; /*) [ -x "$murcottd_rt" ] || case "$murcottd_rt" in *\'"\'* | *";"* | *"|"* | *"&"* | *" -"* | *" /"*) return 1 ;; esac ;; *" "* | *"\t"*) return 1 ;; esac; ' +
    'if { [ -n "${murcottd_runtime:-}" ] && [ "$murcottd_rt" = "$murcottd_runtime" ]; } || { [ -n "${murcottd_legacy_rt:-}" ] && [ "$murcottd_rt" = "$murcottd_legacy_rt" ]; }; then return 0; fi; ' +
    `case "\${murcottd_rt##*/}" in node | node[0-9.]* | nodejs | bun | bun[0-9.]* | ${MURCOTTD_BUN_RUNTIME_FILENAME} | electron) return 0;; *) return 1;; esac; };`
  )
}

/** Defines `murcottd_slot_live_pid`: 0 found (`murcottd_live_pid`), 1 confirmed none, 2 inconclusive, 3 a matching server we cannot signal: kill -0 failed with anything but ESRCH (EPERM in practice, another UID). */
export function posixSlotLivePidShellFunction(): string {
  // Under hidepid=1 or shared hosts only processes whose UID can own this slot (or unverifiable UID) make unreadable /proc cmdline inconclusive.
  const procOwnFn =
    'murcottd_proc_own() { murcottd_pid_state "$1"; [ $? -ne 1 ] || return 1; murcottd_puid=$(stat -c %u "/proc/$1" 2>/dev/null); ' +
    '[ -z "$murcottd_puid" ] || [ -z "$murcottd_suid" ] || [ "$murcottd_puid" = "$murcottd_suid" ] || { [ -n "$murcottd_puid_pid" ] && [ "$murcottd_puid" = "$murcottd_puid_pid" ]; }; }; '
  // Prefer one `ps` snapshot (O(1) spawns on busy hosts), falling back to raw /proc if `ps` truncates argv despite -ww, and checking raw /proc cmdline for Unicode paths (#65477).
  const viaPs =
    'murcottd_sl=$(ps -A -ww -o pid= -o ppid= -o args= 2>/dev/null) || murcottd_sl=; ' +
    'if [ -n "$murcottd_sl" ] && [ -r "/proc/$$/cmdline" ]; then murcottd_scl=$(tr "\\000" " " 2>/dev/null < "/proc/$$/cmdline"); murcottd_sps=$(ps -ww -o args= -p "$$" 2>/dev/null); [ "${#murcottd_sps}" -lt "$(( ${#murcottd_scl} - 4 ))" ] && murcottd_sl=; fi; ' +
    'if [ -n "$murcottd_sl" ]; then ' +
    'murcottd_ps_res=$(printf "%s\\n" "$murcottd_sl" | { murcottd_ps_hit=0; while read -r murcottd_sp murcottd_spp murcottd_sa; do ' +
    '{ [ "$murcottd_sp" = "$$" ] || [ "$murcottd_sp" = "$PPID" ] || [ "$murcottd_spp" = "$$" ]; } && continue; ' +
    'if murcottd_matches_args "$murcottd_sa"; then ' +
    'murcottd_pid_state "$murcottd_sp"; case $? in (0) printf "PID:%s\\n" "$murcottd_sp"; murcottd_ps_hit=1; break;; (2) printf "EPERM\\n"; murcottd_ps_hit=1; break;; esac; fi; ' +
    'case "$murcottd_sa" in (\\[?*) if [ -e "/proc/$murcottd_sp" ] && [ ! -r "/proc/$murcottd_sp/cmdline" ] && murcottd_proc_own "$murcottd_sp"; then printf "UNK\\n"; murcottd_ps_hit=1; break; fi ;; (*"murcottd.js"* | *"murcottd-server.js"* | *"/murcottd --"*) ' +
    'if [ -r "/proc/$murcottd_sp/cmdline" ]; then ' +
    'if murcottd_raw=$(tr "\\000" " " 2>/dev/null < "/proc/$murcottd_sp/cmdline"); then ' +
    'if murcottd_matches_args "$murcottd_raw"; then murcottd_pid_state "$murcottd_sp"; case $? in (0) printf "PID:%s\\n" "$murcottd_sp"; murcottd_ps_hit=1; break;; (2) printf "EPERM\\n"; murcottd_ps_hit=1; break;; esac; fi; ' +
    'elif [ -e "/proc/$murcottd_sp" ] && murcottd_proc_own "$murcottd_sp"; then printf "UNK\\n"; murcottd_ps_hit=1; break; fi; ' +
    'elif [ -e "/proc/$murcottd_sp" ] && [ -r /proc/self/cmdline ] && murcottd_proc_own "$murcottd_sp"; then printf "UNK\\n"; murcottd_ps_hit=1; break; fi;; esac; done; [ "$murcottd_ps_hit" = 0 ] && printf "NONE\\n"; }); ' +
    'case "$murcottd_ps_res" in PID:*) murcottd_live_pid=${murcottd_ps_res#PID:}; return 0;; NONE) return 1;; EPERM) return 3;; *) return 2;; esac; fi; '
  const viaProc =
    '[ -r /proc/self/cmdline ] || return 2; ' +
    'murcottd_unreadable=0; ' +
    'for murcottd_sp in /proc/[0-9]*; do murcottd_sp=${murcottd_sp#/proc/}; ' +
    '{ [ "$murcottd_sp" = "$$" ] || [ "$murcottd_sp" = "$PPID" ]; } && continue; ' +
    'murcottd_sa=$(tr "\\000" " " 2>/dev/null < "/proc/$murcottd_sp/cmdline") || murcottd_sa=$(tr "\\000" " " 2>/dev/null < "/proc/$murcottd_sp/cmdline") || { murcottd_proc_own "$murcottd_sp" && murcottd_unreadable=1; continue; }; ' +
    'if murcottd_matches_args "$murcottd_sa"; then murcottd_pid_state "$murcottd_sp"; case $? in 0) murcottd_live_pid=$murcottd_sp; return 0;; 2) return 3;; esac; fi; done; ' +
    '[ "$murcottd_unreadable" = 1 ] && return 2; return 1;'
  return `${procOwnFn}murcottd_slot_live_pid() { murcottd_live_pid=; if [ -r /proc/self/cmdline ]; then murcottd_suid=$(stat -c %u "$murcottd_ldir" 2>/dev/null || id -u 2>/dev/null); murcottd_puid_pid=$(stat -c %u "$murcottd_pid" 2>/dev/null); fi; ${viaPs}${viaProc} };`
}

/** Assigns `murcottd_lboot` (boot + PID-namespace identity) and `murcottd_pns` (Linux PID-ns inode) consistently across mutex holders. */
export function posixLaunchBootIdentityAssignment(host: RemoteHostPlatform): string {
  const pidNs =
    host.os === 'darwin'
      ? 'murcottd_pns=;'
      : 'murcottd_pns=$(readlink /proc/self/ns/pid 2>/dev/null); murcottd_pns=${murcottd_pns#*:}; ' +
        'if [ -z "$murcottd_lboot" ] && [ -n "$kernel_boot_id" ] && [ -n "$murcottd_pns" ]; then murcottd_lboot="linux:$kernel_boot_id:/$murcottd_pns"; ' +
        'elif [ -n "$murcottd_lboot" ] && [ -n "$murcottd_pns" ]; then case "$murcottd_lboot" in *:*:*) murcottd_lboot="$murcottd_lboot/$murcottd_pns" ;; *:*) murcottd_lboot="$murcottd_lboot:$murcottd_pns" ;; esac; fi;'
  return `${posixCurrentBootIdentityAssignment(host, 'murcottd_lboot')} ${pidNs}`
}

/** Assigns validated persistent `murcottd_lmid` matching `profileStateAccessMachineIdentity()` (rejecting all-zero placeholders). */
export function posixMachineIdAssignment(host: RemoteHostPlatform): string {
  return host.os === 'darwin'
    ? 'murcottd_lmid=$(ioreg -rd1 -c IOPlatformExpertDevice 2>/dev/null | sed -n \'s/.*"IOPlatformUUID" = "\\([^"]*\\)".*/\\1/p\' | head -n 1 | tr "A-Z" "a-z"); case "$murcottd_lmid" in *[!0-9a-f-]* | 00000000-0000-0000-0000-000000000000) murcottd_lmid= ;; ????????-????-????-????-????????????) ;; *) murcottd_lmid= ;; esac;'
    : 'murcottd_lmid=$(cat /etc/machine-id 2>/dev/null || cat /var/lib/dbus/machine-id 2>/dev/null || :); murcottd_lmid=$(printf "%s" "$murcottd_lmid" | tr "A-Z" "a-z"); case "$murcottd_lmid" in *[!0-9a-f]* | 00000000000000000000000000000000) murcottd_lmid= ;; ????????????????????????????????) ;; *) murcottd_lmid= ;; esac;'
}

/** Per-slot mutex + live-incumbent guard so duplicate/concurrent launches never clobber live markers (#59592). */
export function posixSlotLaunchGuardCommands(args: {
  host: RemoteHostPlatform
  lockPath: string
  pidFile: string
  readinessFile: string
  slotBootTag: string
  crossNsProbe: string
  launcher: string
  server: string
  standalone: string
  legacyNodePath?: string
}): string[] {
  const machineIdAssignment = posixMachineIdAssignment(args.host)
  const dataRootOwnedCheck =
    // Prove userDataDir belongs to this host/launch before treating REFUSED or CLEAN probes as exit evidence.
    'murcottd_data_root_owned=0; if [ "$murcottd_is_local_fs" = 1 ] || [ "$murcottd_same_machine" = 1 ]; then ' +
    'if [ -n "$murcottd_pb" ]; then [ "$(cat "$murcottd_data_boot" 2>/dev/null)" = "$murcottd_pb" ] && murcottd_data_root_owned=1; ' +
    'elif [ "$murcottd_is_local_fs" = 1 ]; then murcottd_pm_bid=$(head -n 1 "$murcottd_pm_file" 2>/dev/null); murcottd_cur_bid=$(cat /proc/sys/kernel/random/boot_id 2>/dev/null); ' +
    '[ -n "$murcottd_pm_bid" ] && [ "$murcottd_pm_bid" = "$murcottd_cur_bid" ] && murcottd_legacy_data_owned && murcottd_data_root_owned=1; fi; fi;'
  const bootTimeAssignment =
    args.host.os === 'darwin'
      ? 'murcottd_bt=${murcottd_lboot#darwin:};'
      : 'murcottd_bt=$(while read -r murcottd_k murcottd_v _; do [ "$murcottd_k" = "btime" ] && { printf "%s" "$murcottd_v"; break; }; done < /proc/stat 2>/dev/null);'
  const localPathCheckFn =
    args.host.os === 'darwin'
      ? 'murcottd_path_is_local() { [ "$(df -l "$1" 2>/dev/null | wc -l)" -ge 2 ]; };'
      : 'murcottd_path_is_local() { ' +
        'murcottd_mp=$(stat -c %m "$1" 2>/dev/null); ' +
        'case "$murcottd_mp" in /*) ;; *) murcottd_mp=$(df -P "$1" 2>/dev/null | { read -r _; read -r _ _ _ _ _ murcottd_m && printf "%s" "$murcottd_m"; }) ;; esac; ' +
        'case "$murcottd_mp" in *" "* | *"\\\\"*) murcottd_mp_esc=$(printf "%s" "$murcottd_mp" | sed \'s/\\\\/\\\\134/g; s/ /\\\\040/g\') ;; *) murcottd_mp_esc=$murcottd_mp ;; esac; ' +
        'murcottd_fstype=; murcottd_fsrc=; ' +
        'if [ -n "$murcottd_mp_esc" ] && [ -r /proc/self/mountinfo ]; then ' +
        'while read -r _ _ _ _ murcottd_m5 murcottd_mrest; do ' +
        'if [ "$murcottd_m5" = "$murcottd_mp_esc" ]; then murcottd_mafter=${murcottd_mrest#*" - "}; ' +
        'if [ "$murcottd_mafter" != "$murcottd_mrest" ]; then murcottd_fstype=${murcottd_mafter%% *}; murcottd_fsrc=${murcottd_mafter#* }; murcottd_fsrc=${murcottd_fsrc%% *}; fi; fi; ' +
        'done < /proc/self/mountinfo; fi; ' +
        'case "$murcottd_fsrc" in //*) murcottd_fstype= ;; /dev/*) ;; *:*) murcottd_fstype= ;; esac; ' +
        'case "$murcottd_fstype" in ' +
        'ext2 | ext3 | ext4 | xfs | btrfs | zfs | f2fs | jfs | reiserfs | bcachefs | tmpfs | ramfs | overlay | overlayfs | ecryptfs | vfat | exfat | ntfs | ntfs3 | apfs | hfsplus | ufs | nilfs2 | erofs | squashfs) return 0 ;; ' +
        'fuseblk) case "$murcottd_fsrc" in /dev/*) return 0 ;; esac ;; esac; return 1; };'
  const devFlag = args.host.os === 'darwin' ? '-f %d' : '-c %d'
  const fileMtimeExpr = (varName: string): string =>
    args.host.os === 'darwin'
      ? `stat -f %m "$${varName}" 2>/dev/null`
      : `stat -c %Y "$${varName}" 2>/dev/null`
  const flockAcquire =
    args.host.os === 'darwin'
      ? ''
      : 'if murcottd_path_is_local "$murcottd_sd" && command -v flock >/dev/null 2>&1 && { command exec 9>>"$murcottd_llock.flk"; } 2>/dev/null; then while :; do murcottd_fe=$(LC_ALL=C flock -x -n 9 2>&1); murcottd_fr=$?; if [ "$murcottd_fr" -eq 0 ]; then murcottd_flk=flock; break; elif [ "$murcottd_fr" -eq 1 ] && [ -z "$murcottd_fe" ]; then [ "$(date +%s)" -ge "$murcottd_lend" ] && murcottd_guard_abort M1; murcottd_wstep; else exec 9>&-; break; fi; done; fi; '
  const localRebootCheck =
    `murcottd_pm_mt=$(${fileMtimeExpr('murcottd_need_reboot_check')}); ` +
    'murcottd_is_local_fs=0; murcottd_path_is_local "$murcottd_need_reboot_check" && murcottd_is_local_fs=1; ' +
    'murcottd_same_machine=0; [ -n "$murcottd_lmid" ] && [ "$murcottd_pb_mid" = "$murcottd_lmid" ] && murcottd_same_machine=1; ' +
    'if [ "$murcottd_is_local_fs" = 1 ]; then ' +
    'case "$murcottd_pm_mt:$murcottd_bt" in [0-9]*:[0-9]*) [ "$murcottd_pm_mt" -lt "$murcottd_bt" ] && murcottd_local_reboot=1 ;; esac; fi; ' +
    'if [ "$murcottd_local_reboot" = 0 ]; then ' +
    `${dataRootOwnedCheck} murcottd_ns_probe=$(murcottd_ns_probe_fn); ` +
    `case "$murcottd_ns_probe" in ${posixRelaunchProbeVerdictCases(args.host, fileMtimeExpr)} esac; fi;`
  const inData = (name: string): string => `"$murcottd_ud/${name}"`
  return [
    `murcottd_llock=${args.lockPath}; murcottd_rfile=${args.readinessFile}; murcottd_data_boot=${inData(`.murcottd-launch-boot-${args.slotBootTag}`)}; murcottd_devices_file=${inData(DEVICE_REGISTRY_FILENAME)};`,
    `murcottd_host_inst_file=${inData(HOST_INSTALLATION_FILENAME)}; murcottd_keypair_file=${inData(E2EE_KEYPAIR_FILENAME)}; murcottd_meta_file=${inData(PRIMARY_RUNTIME_METADATA_FILE)}; murcottd_inst_lock=${inData(MURCOTTD_LOCK_FILE_NAME)};`,
    // Define once so WSL direct-exec commands stay well under MAX_COMMAND_LINE_CHARS.
    // The answer is the probe's last non-empty line (a runtime may warn on stdout first); only a known answer is echoed.
    `murcottd_ns_probe_fn() { murcottd_npo=$( { ${args.crossNsProbe}; } | LC_ALL=C tr -d '\\r' | LC_ALL=C sed -n '/[^[:space:]]/h; \${x;p;}'); case "$murcottd_npo" in ${MURCOTTD_PROBE_ANSWERS}) echo "$murcottd_npo" ;; *) echo OTHER ;; esac; }; murcottd_login_umask=$(umask); umask 077; ` +
      `murcottd_rfile_ready() { [ -s "$murcottd_rfile" ] || return 1; [ "$(head -c ${MURCOTTD_READINESS_MAX_BYTES + 1} "$murcottd_rfile" 2>/dev/null | wc -c)" -le ${MURCOTTD_READINESS_MAX_BYTES} ] || return 2; head -c ${MURCOTTD_READINESS_MAX_BYTES} "$murcottd_rfile" 2>/dev/null | grep -q '"murcott_server_ready"'; };`,
    'murcottd_jstr() { sed -n \'s/.*"\'"$1"\'"[[:space:]]*:[[:space:]]*"\\([^"]*\\)".*/\\1/p\' ${2:+"$2"} 2>/dev/null | head -n 1; }; ' +
      'murcottd_legacy_data_owned() { ' +
      'murcottd_rfile_ready || return 1; ' +
      `murcottd_rdev=$(head -c ${MURCOTTD_READINESS_MAX_BYTES} "$murcottd_rfile" 2>/dev/null | murcottd_jstr deviceId); ` +
      '[ -n "$murcottd_rdev" ] && grep -qF "\\"$murcottd_rdev\\"" "$murcottd_devices_file" 2>/dev/null && return 0; ' +
      `murcottd_rcode=$(head -c ${MURCOTTD_READINESS_MAX_BYTES} "$murcottd_rfile" 2>/dev/null | sed -n 's/.*"url"[[:space:]]*:[[:space:]]*"murcott:\\/\\/pair?code=\\([^"&]*\\)".*/\\1/p' | head -n 1); ` +
      'if [ -n "$murcottd_rcode" ]; then ' +
      'case $(( ${#murcottd_rcode} % 4 )) in 2) murcottd_rcode="$murcottd_rcode==" ;; 3) murcottd_rcode="$murcottd_rcode=" ;; esac; ' +
      'murcottd_rdec=$(printf "%s" "$murcottd_rcode" | tr "_-" "/+" | { base64 -d 2>/dev/null || base64 -D 2>/dev/null; }); ' +
      'murcottd_inst=$(murcottd_jstr installationId "$murcottd_host_inst_file"); [ -n "$murcottd_inst" ] && case "$murcottd_rdec" in *"\\"$murcottd_inst\\""*) return 0 ;; esac; ' +
      'murcottd_pk=$(murcottd_jstr publicKeyB64 "$murcottd_keypair_file"); [ -n "$murcottd_pk" ] && case "$murcottd_rdec" in *"\\"$murcottd_pk\\""*) return 0 ;; esac; fi; ' +
      '{ [ -n "$murcottd_rdev" ] || [ -n "$murcottd_rcode" ]; } && return 1; ' +
      `if [ -e "$murcottd_meta_file" ]; then murcottd_rrt=$(head -c ${MURCOTTD_READINESS_MAX_BYTES} "$murcottd_rfile" 2>/dev/null | murcottd_jstr runtimeId); [ -n "$murcottd_rrt" ] && grep -qF "\\"$murcottd_rrt\\"" "$murcottd_meta_file" 2>/dev/null; return $?; fi; ` +
      // Cleanly stopped legacy slot with pairing.available:false: boundEndpoint was already probed non-Murcott/refused; require same local mount as slot.
      `${args.host.os === 'darwin' ? '' : '[ -n "$murcottd_pm" ] && '}{ [ -z "$murcottd_need_reboot_check" ] || [ "$murcottd_need_reboot_check" = "$murcottd_pm_file" ]; } && head -c ${MURCOTTD_READINESS_MAX_BYTES} "$murcottd_rfile" 2>/dev/null | grep -q '"boundEndpoint"[[:space:]]*:[[:space:]]*"ws://' && murcottd_path_is_local "$murcottd_sd" && murcottd_path_is_local "$murcottd_ud" && murcottd_sdev=$(stat ${devFlag} "$murcottd_sd" 2>/dev/null) && murcottd_udev=$(stat ${devFlag} "$murcottd_ud" 2>/dev/null) && [ -n "$murcottd_sdev" ] && [ "$murcottd_sdev" = "$murcottd_udev" ]; };`,
    // Require kernel reboot or verified same-PID-namespace identity before treating murcottd.lock as dead on Linux.
    ...posixEndedPidNamespaceShellFunction(args.host),
    `murcottd_inst_lock_dead() { ` +
      'murcottd_lk_mid=$(murcottd_jstr machineIdentity "$murcottd_inst_lock"); ' +
      '{ [ -z "$murcottd_lk_mid" ] || { [ -n "$murcottd_lmid" ] && [ "$murcottd_lk_mid" = "$murcottd_lmid" ]; }; } || return 1; ' +
      `murcottd_lkm=$(${fileMtimeExpr('murcottd_inst_lock')}); ` +
      'case "$murcottd_lkm:$murcottd_bt" in [0-9]*:[0-9]*) [ "$murcottd_lkm" -lt "$murcottd_bt" ] && return 0 ;; esac; ' +
      `${
        args.host.os === 'darwin'
          ? 'murcottd_lk_pid=$(sed -n \'s/.*"pid"[[:space:]]*:[[:space:]]*\\([1-9][0-9]*\\).*/\\1/p\' "$murcottd_inst_lock" 2>/dev/null | head -n 1); case "$murcottd_lk_pid" in "" | 0* | *[!0-9]* | ??????????*) return 1 ;; esac; murcottd_pid_state "$murcottd_lk_pid"; [ $? -eq 1 ]; };'
          : 'murcottd_lk_bid=$(murcottd_jstr bootId "$murcottd_inst_lock"); murcottd_cur_bid=$(cat /proc/sys/kernel/random/boot_id 2>/dev/null); [ -n "$murcottd_lk_bid" ] && [ -n "$murcottd_cur_bid" ] && [ "$murcottd_lk_bid" != "$murcottd_cur_bid" ] && return 0; ' +
            'murcottd_lk_pns=$(murcottd_jstr linuxPidNs "$murcottd_inst_lock"); if [ -n "$murcottd_lk_pns" ]; then [ -n "$murcottd_pns" ] || return 1; if [ "$murcottd_lk_pns" != "$murcottd_pns" ]; then [ -n "$murcottd_lk_bid" ] && [ "$murcottd_lk_bid" = "$murcottd_cur_bid" ] && [ -n "$murcottd_lk_mid" ] && [ -n "$murcottd_lmid" ] && murcottd_pns_ended "$murcottd_lk_pns"; return $?; fi; else murcottd_lk_host=$(murcottd_jstr host "$murcottd_inst_lock"); { [ -z "$murcottd_lk_host" ] || [ "$murcottd_lk_host" = "$murcottd_lnode" ]; } || return 1; case "$murcottd_lkm" in [0-9]*) [ "$(($(date +%s) - murcottd_lkm))" -ge 300 ] || return 1 ;; *) return 1 ;; esac; fi; ' +
            'murcottd_lk_pid=$(sed -n \'s/.*"pid"[[:space:]]*:[[:space:]]*\\([1-9][0-9]*\\).*/\\1/p\' "$murcottd_inst_lock" 2>/dev/null | head -n 1); case "$murcottd_lk_pid" in "" | 0* | *[!0-9]* | ??????????*) return 1 ;; esac; ' +
            'murcottd_lk_st=$(murcottd_jstr linuxStartTicks "$murcottd_inst_lock"); case "$murcottd_lk_st" in *[!0-9]*) murcottd_lk_st= ;; esac; murcottd_pid_state "$murcottd_lk_pid"; murcottd_lks=$?; [ "$murcottd_lks" -eq 1 ] && return 0; [ "$murcottd_lks" -eq 0 ] && [ -n "$murcottd_lk_st" ] && { murcottd_lk_cs=$(murcottd_pstart "$murcottd_lk_pid" 2>/dev/null); [ -n "$murcottd_lk_cs" ] && [ "$murcottd_lk_cs" != "$murcottd_lk_st" ]; }; };'
      }`,
    posixProcessAliveShellFunction(),
    // 0 live same-UID, 1 proven absent/zombie, 2 EPERM/unverifiable (foreign UID).
    `murcottd_pid_state() { murcottd_pe=$(LC_ALL=C kill -0 "$1" 2>&1) || { case "$murcottd_pe" in ${POSIX_NO_SUCH_PROCESS_CASE}) return 1;; *) return 2;; esac; }; ` +
      'murcottd_st=$(ps -o stat= -p "$1" 2>/dev/null) && [ -n "$murcottd_st" ] || murcottd_st=$(cat "/proc/$1/stat" 2>/dev/null) && murcottd_st=${murcottd_st##*") "}; ' +
      'case "$murcottd_st" in Z*) return 1;; esac; return 0; };',
    posixProcessArgsShellFunction(),
    `murcottd_launcher=${args.launcher}; murcottd_server=${args.server}; murcottd_standalone=${args.standalone};${args.legacyNodePath !== undefined ? ` murcottd_legacy_rt=${quotePosixShell(args.legacyNodePath)};` : ''}`,
    posixSlotServerArgsMatchShellFunction(),
    'murcottd_matches_slot() { { [ "$1" = "$$" ] || [ "$1" = "$PPID" ]; } && return 1; ' +
      'murcottd_ma=$(murcottd_args "$1") || return 1; murcottd_matches_args "$murcottd_ma"; };',
    posixSlotLivePidShellFunction(),
    // Single universal POSIX mutex (mkdir + host/boot/PID-scoped owner file + start-time identity + rmdir; no unmatched globs for zsh NOMATCH).
    'murcottd_lock_claim() { murcottd_oc=$(ls -1 "$1" 2>/dev/null | grep -c "^owner\\."); [ "${murcottd_oc:-0}" -eq 1 ] && [ -e "$1/$murcottd_ofile" ]; }; ' +
      'murcottd_pstart() { if murcottd_ps=$(cat "/proc/$1/stat" 2>/dev/null); then printf "%s\\n" "${murcottd_ps##*") "}" | { read -r _ _ _ _ _ _ _ _ _ _ _ _ _ _ _ _ _ _ _ murcottd_p20 _ && printf "%s" "$murcottd_p20"; }; else TZ=UTC LC_ALL=C ps -o lstart= -p "$1" 2>/dev/null; fi; }; ' +
      `murcottd_guard_abort() { printf "%s\\n%s=%s\\n" ${MURCOTTD_LAUNCH_BLOCKED_MARKER} ${MURCOTTD_LAUNCH_BLOCKED_REASON_KEY} "$1"; exit 1; }; ${posixLaunchMutexOwnerGoneFunction(args.host, fileMtimeExpr)} murcottd_owner_here() { [ -n "$murcottd_lboot" ] && { [ "$1" = "$murcottd_lboot" ] || { [ -n "$murcottd_pns" ] && [ "\${1%:*}" = "\${murcottd_lboot%:*}" ] && [ "\${1#*/}" = "$murcottd_pns" ]; }; }; }; murcottd_fin_boot() { [ -n "$murcottd_lboot" ] && [ "$murcottd_flk" = flock ] || return 0; murcottd_pbt="$murcottd_pid-boot.tmp.$$"; printf "%s\\n%s\\n" "$murcottd_lboot" "$murcottd_lmid" > "$murcottd_pbt" 2>/dev/null && command mv -f "$murcottd_pbt" "$murcottd_pid-boot" 2>/dev/null || { rm -f "$murcottd_pbt" 2>/dev/null; return 1; }; }; ` +
      'murcottd_wstep() { sleep 0.05 2>/dev/null || sleep 1; }; ' +
      `${posixLaunchBootIdentityAssignment(args.host)} ${bootTimeAssignment} ${machineIdAssignment} ${localPathCheckFn} ` +
      'murcottd_lnode=$(uname -n 2>/dev/null || :); murcottd_lid=${murcottd_lmid:-$murcottd_lnode}; murcottd_self_start=$(murcottd_pstart "$$" 2>/dev/null || :); ' +
      'murcottd_otag=$(printf "%s" "${murcottd_lid:-local}_${murcottd_lboot:-noboot}" | tr -c "A-Za-z0-9_-" "_"); murcottd_ofile="owner.${murcottd_otag}.$$"; ' +
      'murcottd_ldir="$murcottd_llock.d"; murcottd_ltmp="$murcottd_llock.tmp.${murcottd_otag}.$$"; murcottd_ticket=; murcottd_spid=; murcottd_dbt=; murcottd_pbt=; murcottd_dbb=; murcottd_lheld=0; murcottd_flk=; ' +
      'trap \'rm -f "$murcottd_ltmp" ${murcottd_dbt:+"$murcottd_dbt"} ${murcottd_pbt:+"$murcottd_pbt"} ${murcottd_dbb:+"$murcottd_dbb"} ${murcottd_ticket:+"$murcottd_ticket"} ${murcottd_spid:+"$murcottd_spid" "$murcottd_spid.tmp"} 2>/dev/null; if [ "$murcottd_lheld" = 1 ]; then rm -f "$murcottd_ldir/$murcottd_ofile" 2>/dev/null; rmdir "$murcottd_ldir" 2>/dev/null; fi; exec 9>&- 2>/dev/null\' EXIT; ' +
      "trap 'exit 129' HUP; trap 'exit 130' INT; trap 'exit 143' TERM; " +
      `murcottd_lend=$(($(date +%s) + 11)); ${flockAcquire}` +
      'murcottd_lempty=0; while :; do ' +
      'if mkdir "$murcottd_ldir" 2>/dev/null; then ' +
      'if printf "%s\\n%s\\n%s\\n%s\\n" "$murcottd_lboot" "$murcottd_self_start" "$murcottd_lid" "$murcottd_flk" > "$murcottd_ltmp" 2>/dev/null && { ln "$murcottd_ltmp" "$murcottd_ldir/$murcottd_ofile" 2>/dev/null || { [ ! -e "$murcottd_ldir/$murcottd_ofile" ] && command mv "$murcottd_ltmp" "$murcottd_ldir/$murcottd_ofile" 2>/dev/null; }; }; then ' +
      'rm -f "$murcottd_ltmp" 2>/dev/null; ' +
      'if murcottd_lock_claim "$murcottd_ldir"; then murcottd_lheld=1; break; fi; ' +
      'rm -f "$murcottd_ldir/$murcottd_ofile" 2>/dev/null; rmdir "$murcottd_ldir" 2>/dev/null; ' +
      'else rm -f "$murcottd_ltmp" 2>/dev/null; rmdir "$murcottd_ldir" 2>/dev/null; fi; ' +
      'else murcottd_seen=0; murcottd_owners=$(ls -1 "$murcottd_ldir" 2>/dev/null | grep "^owner\\."); ' +
      'if [ -n "$murcottd_owners" ]; then murcottd_seen=1; murcottd_lempty=0; ' +
      'printf "%s\\n" "$murcottd_owners" | while IFS= read -r murcottd_on; do murcottd_of="$murcottd_ldir/$murcottd_on"; [ -e "$murcottd_of" ] || continue; ' +
      'murcottd_lp=${murcottd_on##*.}; ' +
      'murcottd_oh=$(head -n 1 "$murcottd_of" 2>/dev/null); murcottd_os=$(sed -n "2p" "$murcottd_of" 2>/dev/null); murcottd_omid=$(sed -n "3p" "$murcottd_of" 2>/dev/null); murcottd_oflk=$(sed -n "4p" "$murcottd_of" 2>/dev/null); ' +
      'case "$murcottd_lp" in "" | 0* | *[!0-9]* | ??????????* ) ;; * ) ' +
      'murcottd_reclaim=0; murcottd_owner_gone && murcottd_reclaim=1; ' +
      'if [ "$murcottd_reclaim" = 1 ]; then rm -f "$murcottd_of" 2>/dev/null; rmdir "$murcottd_ldir" 2>/dev/null; fi;; esac; done; fi; ' +
      'if [ "$murcottd_seen" = 0 ] && [ -d "$murcottd_ldir" ]; then ' +
      'murcottd_lempty=$((murcottd_lempty + 1)); [ "$murcottd_lempty" -ge 5 ] && { rmdir "$murcottd_ldir" 2>/dev/null; murcottd_lempty=0; }; fi; fi; ' +
      '[ "$(date +%s)" -ge "$murcottd_lend" ] && murcottd_guard_abort M2; ' +
      'murcottd_wstep; done;',
    // Never replace markers from another host or isolated PID namespace; verify boot+PID-ns identity independently of hostname.
    `murcottd_pm_file="$murcottd_pid${MURCOTTD_PID_MACHINE_FILENAME.slice(MURCOTTD_PID_FILENAME.length)}";`,
    'murcottd_pm_boot_file="$murcottd_pid-boot";',
    'murcottd_pb=$(head -n 1 "$murcottd_pm_boot_file" 2>/dev/null); murcottd_pb_mid=$(sed -n "2p" "$murcottd_pm_boot_file" 2>/dev/null); murcottd_pb_st=$(sed -n "3p" "$murcottd_pm_boot_file" 2>/dev/null); murcottd_pm=$(cat "$murcottd_pm_file" 2>/dev/null); ' +
      'murcottd_need_reboot_check=; ' +
      'if [ -n "$murcottd_pb" ]; then ' +
      'murcottd_same_boot=0; ' +
      'if [ -n "$murcottd_lboot" ] && { [ "$murcottd_pb" = "$murcottd_lboot" ] || { [ -n "$murcottd_pns" ] && case "$murcottd_pb" in */*) [ "${murcottd_pb%:*}" = "${murcottd_lboot%:*}" ] && [ "${murcottd_pb##*/}" = "$murcottd_pns" ] ;; *) false ;; esac; }; }; then murcottd_same_boot=1; fi; ' +
      'if [ "$murcottd_same_boot" != 1 ] || { [ -n "$murcottd_pb_mid" ] && [ -n "$murcottd_lmid" ] && [ "$murcottd_pb_mid" != "$murcottd_lmid" ]; }; then murcottd_need_reboot_check=$murcottd_pm_boot_file; fi; ' +
      `elif [ -n "$murcottd_pm" ]; then murcottd_here=$(${MURCOTTD_LAUNCH_MACHINE_COMMAND} 2>/dev/null); ` +
      '[ "$murcottd_pm" != "$murcottd_here" ] && murcottd_need_reboot_check=$murcottd_pm_file; fi; ' +
      'if [ -n "$murcottd_need_reboot_check" ]; then ' +
      `murcottd_local_reboot=0; ${localRebootCheck} ` +
      '[ "$murcottd_local_reboot" = 1 ] || murcottd_guard_abort "F:$murcottd_ns_probe:$murcottd_is_local_fs$murcottd_data_root_owned"; fi;',
    `murcottd_cur_pid=$(cat ${args.pidFile} 2>/dev/null);`,
    'case "$murcottd_cur_pid" in "" | 0* | *[!0-9]* | ??????????* ) ;; ' +
      '* ) if [ "$murcottd_cur_pid" != "$$" ] && [ "$murcottd_cur_pid" != "$PPID" ]; then ' +
      'murcottd_pid_state "$murcottd_cur_pid"; murcottd_cps=$?; ' +
      'if [ "$murcottd_cps" -eq 0 ]; then ' +
      'if murcottd_cur_ma=$(murcottd_args "$murcottd_cur_pid"); then ' +
      `if murcottd_matches_args "$murcottd_cur_ma"; then printf "%s\\n%s\\n" ${MURCOTTD_LAUNCH_REUSED_MARKER} "$murcottd_cur_pid"; exit 0; fi; ` +
      'elif murcottd_alive "$murcottd_cur_pid"; then murcottd_guard_abort P1; fi; ' +
      'elif [ "$murcottd_cps" -eq 2 ]; then ' +
      'if ! murcottd_cur_ma=$(murcottd_args "$murcottd_cur_pid") || murcottd_matches_args "$murcottd_cur_ma"; then murcottd_guard_abort P2; fi; fi; fi;; esac;',
    'murcottd_slot_live_pid; murcottd_scan_st=$?;',
    // Defer .murcottd-pid repair until the caller validates runtime metadata ownership so stale readiness is never promoted to LIVE.
    `if [ "$murcottd_scan_st" -eq 0 ] && [ -n "$murcottd_live_pid" ]; then printf "%s\\n%s\\n" ${MURCOTTD_LAUNCH_REUSED_MARKER} "$murcottd_live_pid"; exit 0; fi;`,
    'case "$murcottd_scan_st" in 2) murcottd_guard_abort S1 ;; 3) murcottd_guard_abort S2 ;; esac;',
    // Unmarked slots, legacy .murcottd-pid-machine, or Linux hosts without PID-ns ID lack namespace identity; probe the data root before replacing markers.
    'if { [ -z "$murcottd_pb" ] || { [ -r /proc/self/cmdline ] && [ -z "$murcottd_pns" ]; }; } && [ -z "$murcottd_need_reboot_check" ]; then ' +
      'murcottd_leg_probe=$(murcottd_ns_probe_fn); ' +
      'case "$murcottd_leg_probe" in CLEAN | REFUSED | MISSING_SOCK) ' +
      'murcottd_rfile_ready; case $? in 0) murcottd_legacy_data_owned || murcottd_guard_abort U1 ;; 2) murcottd_guard_abort U2 ;; esac; ' +
      'if [ "$murcottd_leg_probe" = REFUSED ]; then { murcottd_path_is_local "$murcottd_meta_file" && { [ ! -e "$murcottd_inst_lock" ] || { murcottd_path_is_local "$murcottd_inst_lock" && murcottd_inst_lock_dead; }; }; } || murcottd_guard_abort U:REFUSED; fi; ' +
      'if [ "$murcottd_leg_probe" = MISSING_SOCK ]; then { [ -e "$murcottd_inst_lock" ] && murcottd_path_is_local "$murcottd_inst_lock" && murcottd_inst_lock_dead; } || murcottd_guard_abort U:MISSING_SOCK; fi ;; ' +
      'BAD_META) murcottd_rfile_ready; case $? in 0) murcottd_legacy_data_owned || murcottd_guard_abort U1 ;; 2) murcottd_guard_abort U2 ;; esac; murcottd_leg_ok=0; murcottd_leg_lk=; ' +
      `if [ -e "$murcottd_inst_lock" ]; then if murcottd_path_is_local "$murcottd_inst_lock"; then murcottd_leg_lk=1; murcottd_lkm=$(${fileMtimeExpr('murcottd_inst_lock')}); case "$murcottd_lkm" in [0-9]*) [ "$(($(date +%s) - murcottd_lkm))" -gt 30 ] && murcottd_inst_lock_dead && murcottd_leg_ok=1 ;; esac; fi; ` +
      `elif [ -e "$murcottd_meta_file" ] && murcottd_path_is_local "$murcottd_meta_file"; then murcottd_mm=$(${fileMtimeExpr('murcottd_meta_file')}); case "$murcottd_mm:$murcottd_bt" in [0-9]*:[0-9]*) [ "$murcottd_mm" -lt "$murcottd_bt" ] && murcottd_leg_ok=1 ;; esac; fi; [ "$murcottd_leg_ok" = 1 ] || { [ -z "$murcottd_leg_lk" ] || murcottd_guard_abort U:BAD_META:LOCK; murcottd_guard_abort U:BAD_META; } ;; ` +
      '*) murcottd_guard_abort "U:$murcottd_leg_probe" ;; esac; fi;'
  ]
}

/** Hold the launch lock until the launched PID has exec'd into the server (or exited); only abort proven hung wrappers. */
export function posixWaitForSlotExecCommand(pidExpr: string): string {
  return (
    'murcottd_eend=$(($(date +%s) + 10)); ' +
    `while [ "$(date +%s)" -lt "$murcottd_eend" ] && murcottd_alive ${pidExpr} && ! murcottd_matches_slot ${pidExpr}; do murcottd_wstep; done; ` +
    `if murcottd_matches_slot ${pidExpr}; then :; ` +
    `elif ! murcottd_alive ${pidExpr}; then [ ! -e "$murcottd_inst_lock" ] && [ ! -e "$murcottd_meta_file" ] && [ ! -s "$murcottd_rfile" ] && rm -f "$murcottd_pid-boot" "$murcottd_data_boot" 2>/dev/null || :; ` +
    `else murcottd_ea=$(murcottd_args ${pidExpr} 2>/dev/null); ` +
    'while :; do case "$murcottd_ea" in " "* | "\t"*) murcottd_ea=${murcottd_ea#?} ;; *) break ;; esac; done; ' +
    'case "$murcottd_ea" in sh\\ * | */sh\\ * | bash\\ * | */bash\\ * | dash\\ * | */dash\\ * | zsh\\ * | */zsh\\ * | ash\\ * | */ash\\ * | ksh\\ * | */ksh\\ *) ' +
    `case "$murcottd_ea" in *"murcottd_matches_slot()"* | *"murcottd-launch"*) kill ${pidExpr} 2>/dev/null || :; rm -f "$murcottd_pid" 2>/dev/null || :;; esac;; esac; ` +
    'exit 1; fi;'
  )
}
