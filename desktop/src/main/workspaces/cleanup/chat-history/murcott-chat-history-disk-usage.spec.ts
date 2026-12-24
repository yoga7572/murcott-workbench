import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { readMurcottChatHistoryDiskUsage } from './murcott-chat-history-disk-usage'

describe('readMurcottChatHistoryDiskUsage', () => {
  const dirs: string[] = []

  afterEach(async () => {
    await Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })))
  })

  async function makeDir(): Promise<string> {
    const dir = await mkdtemp(join(tmpdir(), 'murcott-chat-usage-'))
    dirs.push(dir)
    return dir
  }

  it('sums the domain database and its WAL and ignores a held legacy journal', async () => {
    const dir = await makeDir()
    await writeFile(join(dir, 'agent-session-domain.db'), Buffer.alloc(4096))
    await writeFile(join(dir, 'agent-session-domain.db-wal'), Buffer.alloc(1024))
    await writeFile(join(dir, 'agent-session-journal.db'), Buffer.alloc(9999))

    expect(await readMurcottChatHistoryDiskUsage(dir)).toEqual({ bytes: 5120 })
  })

  it('falls back to the legacy journal when no domain database exists, and returns 0 when empty', async () => {
    const empty = await makeDir()
    expect(await readMurcottChatHistoryDiskUsage(empty)).toEqual({ bytes: 0 })

    const legacy = await makeDir()
    await writeFile(join(legacy, 'agent-session-journal.db'), Buffer.alloc(2048))
    await writeFile(join(legacy, 'agent-session-journal.db-wal'), Buffer.alloc(512))
    expect(await readMurcottChatHistoryDiskUsage(legacy)).toEqual({ bytes: 2560 })
  })
})
