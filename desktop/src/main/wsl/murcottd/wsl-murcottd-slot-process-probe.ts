/** Whether any process runs from an murcottd slot: its server, or a terminal daemon a candidate spawned there, which outlives the candidate's stop. */
import { quotePosixShell } from '../../../shared/shell/launch/shell-argument-quoting'
import { posixProcessArgsShellFunction } from '../../managed-server/install/murcottd-remote-host-support'
import { isMurcottdInstallDirLive } from '../../managed-server/install/murcottd-remote-gc'
import {
  execCommand,
  isUnconfirmedSshCommandTermination
} from '../../ssh/remote-exec/remote-exec-command'
import { joinRemotePath, type RemoteHostPlatform } from '../../ssh/remote-host/ssh-remote-platform'
import type { MurcottdSlotOptions } from '../../managed-server/activation/murcottd-recovery-slot'

// Every shell running this probe carries it in argv, so the probe never counts itself.
const PROBE_MARKER = '__MURCOTT_SLOT_PROCESS_PROBE__'

/** Prints LIVE, DEAD or UNKNOWN; anything unreadable is UNKNOWN. */
export function wslMurcottdSlotProcessProbeCommand(
  host: RemoteHostPlatform,
  slotDir: string,
  userDataDir: string
): string {
  const slot = quotePosixShell(`${slotDir.replace(/\/+$/u, '')}/`)
  const daemonDir = quotePosixShell(joinRemotePath(host, userDataDir, 'daemon'))
  const inSlot =
    'grep -F -e "$murcottd_slot" -e "$murcottd_real/" | ' +
    `grep -vF -- ${PROBE_MARKER} | grep -q .`
  return [
    `murcottd_slot=${slot}; murcottd_ddir=${daemonDir}; : ${PROBE_MARKER};`,
    // Node realpaths its entry, so a daemon behind a symlinked home names the resolved slot.
    'murcottd_real=$(cd "$murcottd_slot" 2>/dev/null && pwd -P) && [ -n "$murcottd_real" ] || { echo UNKNOWN; exit 0; };',
    posixProcessArgsShellFunction(),
    // A live daemon whose pid file names it must be identified, not skipped.
    'for murcottd_df in "$murcottd_ddir"/daemon-v*.pid; do [ -f "$murcottd_df" ] || continue;',
    'murcottd_dp=$(sed -n \'s/.*"pid":\\([0-9][0-9]*\\).*/\\1/p\' "$murcottd_df" | head -n 1);',
    '[ -n "$murcottd_dp" ] || continue; kill -0 "$murcottd_dp" 2>/dev/null || continue;',
    'murcottd_da=$(murcottd_args "$murcottd_dp") || { echo UNKNOWN; exit 0; };',
    `printf '%s\\n' "$murcottd_da" | ${inSlot} && { echo LIVE; exit 0; };`,
    'done;',
    // Capture first so the filters below never list themselves.
    'if murcottd_all=$(ps -ww -eo args= 2>/dev/null) && [ -n "$murcottd_all" ]; then :;',
    'elif [ -r /proc/self/cmdline ]; then',
    'murcottd_all=$(for murcottd_p in /proc/[0-9]*; do tr "\\000" " " < "$murcottd_p/cmdline" 2>/dev/null; echo; done);',
    'else echo UNKNOWN; exit 0; fi;',
    `if printf '%s\\n' "$murcottd_all" | ${inSlot}; then echo LIVE; else echo DEAD; fi`
  ].join(' ')
}

/** True unless both the server's pid file and a process scan prove nothing runs from the slot. */
export async function isWslMurcottdSlotInUse(
  slot: MurcottdSlotOptions,
  slotDir: string
): Promise<boolean> {
  if (await isMurcottdInstallDirLive(slot, slotDir)) {
    return true
  }
  try {
    const answer = await execCommand(
      slot.conn,
      wslMurcottdSlotProcessProbeCommand(slot.host, slotDir, slot.userDataDir),
      { wrapCommand: true, signal: slot.signal }
    )
    return answer.trim().split('\n').at(-1)?.trim() !== 'DEAD'
  } catch (error) {
    if (isUnconfirmedSshCommandTermination(error)) {
      throw error
    }
    return true
  }
}
