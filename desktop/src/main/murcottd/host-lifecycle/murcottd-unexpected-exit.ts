import { uptime } from 'node:os'
import type { MurcottdUnexpectedExit } from '../../../shared/remote-runtime/murcottd-lifecycle/murcottd-unexpected-exit'
import type { MurcottdLockRecord } from '../instance-lock/murcottd-instance-lock-record'

/** A reclaimed murcottd lock from this boot means that run died; without boot evidence a reboot cannot be ruled out. */
export function reclaimedUnexpectedExit(
  holder: MurcottdLockRecord,
  self: Pick<MurcottdLockRecord, 'bootId'>,
  // Linux reads the kernel boot time; elsewhere the OS uptime gives it.
  bootStartedAtMs: number = Date.now() - uptime() * 1000
): MurcottdUnexpectedExit | null {
  const sameBoot =
    holder.bootId && self.bootId
      ? holder.bootId === self.bootId
      : Date.parse(holder.acquiredAt) >= bootStartedAtMs
  return holder.role !== 'desktop' && sameBoot
    ? { pid: holder.pid, version: holder.version, acquiredAt: holder.acquiredAt }
    : null
}

let previousUnexpectedExit: MurcottdUnexpectedExit | null = null
let runFailed = false

/** A fatal stop keeps the instance lock, so the next start reports this run as unexpected. */
export function markMurcottdRunFailed(): void {
  runFailed = true
}

export function murcottdRunFailed(): boolean {
  return runFailed
}

/** Set once from the startup lock acquisition, before readiness publishes health. */
export function recordMurcottdPreviousUnexpectedExit(exit: MurcottdUnexpectedExit | null): void {
  previousUnexpectedExit = exit
}

export function murcottdPreviousUnexpectedExit(): MurcottdUnexpectedExit | null {
  return previousUnexpectedExit
}
