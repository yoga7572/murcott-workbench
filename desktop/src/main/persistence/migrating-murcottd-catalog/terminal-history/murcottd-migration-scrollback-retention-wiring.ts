import type { Store } from '../../loading-store/store'
import {
  listMurcottdMigrationSourceCutovers,
  setMurcottdMigrationJournalChangeListener
} from '../cutover-journals/murcottd-migration-cutover-journal'

export function installMurcottdMigrationScrollbackRetention(
  userDataPath: string,
  store: Pick<Store, 'syncMurcottdMigrationScrollbackRetention'>
): void {
  const sync = (path: string): void => {
    try {
      // Retain bytes until durable commit/abort; closed tabs must still upload on retry.
      const pending = listMurcottdMigrationSourceCutovers(path).filter(
        (cutover) => cutover.phase === 'source-fenced' || cutover.phase === 'destination-staged'
      )
      store.syncMurcottdMigrationScrollbackRetention(pending.map((cutover) => cutover.manifest))
    } catch (error) {
      // An unreadable journal keeps whatever is held; releasing on a guess could lose bytes.
      console.warn('[murcottd-migration] Could not sync scrollback retention:', error)
    }
  }
  setMurcottdMigrationJournalChangeListener(sync)
  sync(userDataPath)
}
