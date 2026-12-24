import { app } from 'electron'
import { join } from 'node:path'

let murcottProfileDirectory: string | null = null

/** Browser profile ids repeat across Murcott profiles ("default"), so their extension data lives per Murcott profile. */
export function configureBrowserExtensionProfileDataDirectory(profileDirectory: string): void {
  murcottProfileDirectory = profileDirectory
}

/** Root of the per-browser-profile extension stores (sync storage, grants and state, DNR). */
export function getBrowserExtensionProfileDataDirectory(): string {
  return join(murcottProfileDirectory ?? app.getPath('userData'), 'browser-extensions')
}
