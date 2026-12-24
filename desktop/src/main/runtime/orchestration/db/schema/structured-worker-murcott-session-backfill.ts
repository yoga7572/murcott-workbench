import type Database from '../../../../sqlite/sync-database'
import { isMurcottSessionId } from '../../../../../shared/agent-session/identity/murcott-session-address'
import {
  STRUCTURED_WORKER_HANDLE_PREFIX,
  isStructuredWorkerHandle
} from '../../../../../shared/orchestration/workers/structured-worker-handle'
import {
  STRUCTURED_WORKER_INCARNATION_PREFIX,
  sessionIdFromStructuredWorkerIncarnation
} from '../../terminal-authority/structured-sessions/structured-worker-identity'
import { currentRunCoordinatorMurcottSessionIdSql } from '../runs/run-coordinator-murcott-session'

const CURRENT_COORDINATOR_MURCOTT_SESSION_ID_SQL = currentRunCoordinatorMurcottSessionIdSql('runs')

// GLOB narrows by case-sensitive prefix; canonical identity predicates still decide.
const HANDLE_GLOB = `${STRUCTURED_WORKER_HANDLE_PREFIX}*`
const INCARNATION_GLOB = `${STRUCTURED_WORKER_INCARNATION_PREFIX}*`

const RECORDED_WORKER_SESSIONS_SQL = `
  SELECT assignee_handle AS handle, process_incarnation AS incarnation FROM dispatch_contexts
  WHERE assignee_handle GLOB ? AND process_incarnation GLOB ?
  UNION
  SELECT terminal_handle, process_incarnation FROM worker_terminal_resources
  WHERE terminal_handle GLOB ? AND process_incarnation GLOB ?`

// Partial indexes hold exactly the rows still to backfill, so each open reads those, not every Dispatch.
const ASSIGNEE_PENDING_SQL = `assignee_murcott_session_id IS NULL
  AND (process_incarnation GLOB '${INCARNATION_GLOB}' OR assignee_handle GLOB '${HANDLE_GLOB}')`
const CREATOR_PENDING_SQL = `creator_murcott_session_id IS NULL AND creator_handle GLOB '${HANDLE_GLOB}'`

/** Backfill only unambiguous local non-WSL structured incarnation evidence, never pane identity or a current recorded id.
 * Repeat on every open because rollback writers can omit these columns after the v42 stamp; SQLite keeps
 * the partial indexes current for every writer, old builds included. */
export function backfillStructuredWorkerMurcottSessionIds(db: Database.Database): void {
  db.exec(`
    CREATE INDEX IF NOT EXISTS idx_dispatch_assignee_murcott_session_backfill
      ON dispatch_contexts(id) WHERE ${ASSIGNEE_PENDING_SQL};
    CREATE INDEX IF NOT EXISTS idx_dispatch_creator_murcott_session_backfill
      ON dispatch_contexts(id) WHERE ${CREATOR_PENDING_SQL};
  `)
  let recordedSessions: Map<string, Set<string>> | undefined
  const murcottSessionIdFor = (handle: unknown, incarnation: unknown): string | null => {
    if (incarnation != null && typeof incarnation !== 'string') {
      return null
    }
    const sessions = new Set<string>()
    if (incarnation != null) {
      const sessionId = sessionIdFromStructuredWorkerIncarnation(incarnation)
      if (!sessionId) {
        // A live non-structured incarnation says this row is some other process.
        return null
      }
      sessions.add(sessionId)
    }
    if (typeof handle === 'string' && isStructuredWorkerHandle(handle)) {
      recordedSessions ??= recordedWorkerSessionsByHandle(db)
      for (const sessionId of recordedSessions.get(handle) ?? []) {
        sessions.add(sessionId)
      }
    }
    const [sessionId, ...others] = sessions
    return sessionId && others.length === 0 && isMurcottSessionId(sessionId) ? sessionId : null
  }

  const assignees = db
    .prepare(
      `SELECT id, assignee_handle, process_incarnation
       FROM dispatch_contexts INDEXED BY idx_dispatch_assignee_murcott_session_backfill
       WHERE ${ASSIGNEE_PENDING_SQL}`
    )
    .all()
  const setAssignee = db.prepare(
    `UPDATE dispatch_contexts SET assignee_murcott_session_id = ?
     WHERE id = ? AND assignee_murcott_session_id IS NULL`
  )
  for (const row of assignees) {
    const murcottSessionId = murcottSessionIdFor(row.assignee_handle, row.process_incarnation)
    if (murcottSessionId && typeof row.id === 'string') {
      setAssignee.run(murcottSessionId, row.id)
    }
  }

  const creators = db
    .prepare(
      `SELECT id, creator_handle
       FROM dispatch_contexts INDEXED BY idx_dispatch_creator_murcott_session_backfill
       WHERE ${CREATOR_PENDING_SQL}`
    )
    .all()
  const setCreator = db.prepare(
    `UPDATE dispatch_contexts SET creator_murcott_session_id = ?
     WHERE id = ? AND creator_murcott_session_id IS NULL`
  )
  for (const row of creators) {
    const murcottSessionId = murcottSessionIdFor(row.creator_handle, null)
    if (murcottSessionId && typeof row.id === 'string') {
      setCreator.run(murcottSessionId, row.id)
    }
  }

  // An old-generation coordinator id is stale; backfill from the handle's proven session.
  const coordinators = db
    .prepare(
      `SELECT id, coordinator_handle FROM runs
       WHERE ${CURRENT_COORDINATOR_MURCOTT_SESSION_ID_SQL} IS NULL AND coordinator_handle GLOB ?`
    )
    .all(HANDLE_GLOB)
  const setCoordinator = db.prepare(
    `UPDATE runs SET coordinator_murcott_session_id = ?,
       coordinator_murcott_session_id_generation = consumer_generation
     WHERE id = ? AND ${CURRENT_COORDINATOR_MURCOTT_SESSION_ID_SQL} IS NULL`
  )
  for (const row of coordinators) {
    const murcottSessionId = murcottSessionIdFor(row.coordinator_handle, null)
    if (murcottSessionId && typeof row.id === 'string') {
      setCoordinator.run(murcottSessionId, row.id)
    }
  }
}

function recordedWorkerSessionsByHandle(db: Database.Database): Map<string, Set<string>> {
  const sessionsByHandle = new Map<string, Set<string>>()
  const rows = db
    .prepare(RECORDED_WORKER_SESSIONS_SQL)
    .all(HANDLE_GLOB, INCARNATION_GLOB, HANDLE_GLOB, INCARNATION_GLOB)
  for (const row of rows) {
    const sessionId =
      typeof row.incarnation === 'string'
        ? sessionIdFromStructuredWorkerIncarnation(row.incarnation)
        : null
    if (typeof row.handle !== 'string' || !sessionId) {
      continue
    }
    const sessions = sessionsByHandle.get(row.handle) ?? new Set<string>()
    sessions.add(sessionId)
    sessionsByHandle.set(row.handle, sessions)
  }
  return sessionsByHandle
}
