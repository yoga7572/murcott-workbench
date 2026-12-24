import { createHash, type Hash } from 'node:crypto'
import type SyncDatabase from '../../../sqlite/sync-database'
import { asRecord } from '../../parsing/session-record-fields'
import type { MurcottJournalCaptureResume } from './murcott-journal-sqlite-protocol'
import {
  VISIBLE_MESSAGE_WHERE,
  type MurcottJournalVisibleMessages
} from './session-scanner-murcott-journal-sqlite-read'

const MURCOTT_JOURNAL_PREFIX_HASH_VERSION = 'murcott-journal-prefix-v1'

export type MurcottJournalPrefixScope = MurcottJournalVisibleMessages & {
  db: SyncDatabase
  args: { murcottSessionId: string }
  tailSeqColumn: string
}

export function verifyMurcottJournalPrefixHash(
  scope: MurcottJournalPrefixScope & { resume: MurcottJournalCaptureResume }
): Hash | null {
  const { header, floorClause, resume } = scope
  const prefixRows = scope.db
    .prepare(
      `SELECT item_id, sequence, sequence_index, ordinal, revision${scope.tailSeqColumn}
       FROM journal_items
       WHERE ${VISIBLE_MESSAGE_WHERE}${floorClause} AND sequence <= ?
       ORDER BY sequence ASC, sequence_index ASC, ordinal ASC`
    )
    .iterate(scope.args.murcottSessionId, header.epoch, ...scope.floorParams, resume.afterSequence)
  const hasher = createMurcottJournalPrefixHasher(header.epoch, scope.contextFloor)
  for (const raw of prefixRows) {
    updateMurcottJournalPrefixHash(hasher, asRecord(raw))
  }
  return hasher.copy().digest('hex') === resume.prefixHash ? hasher : null
}

export function createMurcottJournalPrefixHasher(epoch: string, contextFloor: number | null): Hash {
  return createHash('sha256')
    .update(MURCOTT_JOURNAL_PREFIX_HASH_VERSION)
    .update('\0')
    .update(epoch)
    .update('\0')
    .update(contextFloor === null ? '' : String(contextFloor))
}

export function updateMurcottJournalPrefixHash(
  hasher: Hash,
  row: Record<string, unknown> | null
): void {
  const itemId = typeof row?.item_id === 'string' ? row.item_id : ''
  const sequence = Number(row?.sequence ?? 0)
  const sequenceIndex = Number(row?.sequence_index ?? 0)
  const ordinal = Number(row?.ordinal ?? 0)
  const effectiveRevision = Math.max(Number(row?.revision ?? 0), Number(row?.tail_seq ?? 0))
  hasher
    .update('\0')
    .update(itemId)
    .update('\0')
    .update(String(sequence))
    .update('\0')
    .update(String(sequenceIndex))
    .update('\0')
    .update(String(ordinal))
    .update('\0')
    .update(String(effectiveRevision))
}
