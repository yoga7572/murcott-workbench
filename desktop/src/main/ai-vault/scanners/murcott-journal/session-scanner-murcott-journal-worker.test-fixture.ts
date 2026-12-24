import { createRequire } from 'node:module'
import { resolve } from 'node:path'
import { spawnWorkerThread } from '../../../worker-threads/worker-thread-spawn'
import type * as MurcottJournalWorker from './session-scanner-murcott-journal-worker'

let client: MurcottJournalWorker.MurcottJournalSqliteWorkerClient | null = null

/** Mock factory body: route the journal worker API to a real reader thread running the source entry. */
export function realMurcottJournalWorker(
  actual: typeof MurcottJournalWorker
): typeof MurcottJournalWorker {
  const require = createRequire(import.meta.url)
  const loader = require.resolve('tsx/cjs')
  const entry = resolve('src/main/foreign-sqlite-readers/foreign-sqlite-reader-entry.ts')
  const current = () => {
    client ??= new actual.MurcottJournalSqliteWorkerClient({
      workerFactory: () =>
        spawnWorkerThread(`require(${JSON.stringify(loader)}); require(${JSON.stringify(entry)})`, {
          name: 'murcott-foreign-sqlite-reader',
          eval: true,
          execArgv: ['--conditions=murcott-source']
        })
    })
    return client
  }
  return {
    ...actual,
    getMurcottJournalSqliteClient: async () => current(),
    discoverMurcottJournalRowsViaWorker: (args) => current().discover(args),
    parseMurcottJournalSessionViaWorker: (args) => current().parse(args),
    captureMurcottJournalSessionViaWorker: (args) => current().capture(args)
  }
}

export function disposeRealMurcottJournalWorker(): void {
  client?.dispose()
  client = null
}
