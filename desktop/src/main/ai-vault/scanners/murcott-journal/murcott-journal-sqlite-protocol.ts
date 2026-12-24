import type {
  AiVaultAgent,
  AiVaultScanIssue,
  AiVaultSession
} from '../../../../shared/ai-vault/contracts/ai-vault-types'
import { extractString } from '../../../../shared/text/trimmed-string'
import { splitWorktreeIdForFilesystem } from '../../../../shared/worktree/id'
import type { TranscriptMessage } from '../../transcripts/session-transcript-consumers'

export type MurcottJournalDiscoveryRow = {
  sessionId: string
  nativeId: string | null
  agent: AiVaultAgent
  cwd: string | null
  mtimeMs: number
  lastSequence: number
}

export type MurcottJournalDiscoverValue = {
  rows: MurcottJournalDiscoveryRow[]
  issues: AiVaultScanIssue[]
}

export type MurcottJournalCaptureResume = {
  afterSequence: number
  prefixHash: string
}

export type MurcottJournalCaptureValue = {
  session: AiVaultSession | null
  messages: TranscriptMessage[]
  mode: 'append' | 'replace'
  committedSequence: number
  prefixHash?: string
}

export type MurcottJournalDiscoverRequest = {
  id: number
  kind: 'murcottJournalDiscover'
  dbPath: string
  folderWorkspacePathsById?: Readonly<Record<string, string>>
}

export type MurcottJournalParseRequest = {
  id: number
  kind: 'murcottJournalParse'
  dbPath: string
  murcottSessionId: string
  platform: NodeJS.Platform
  fullFirstUserPrompt?: boolean
  folderWorkspacePathsById?: Readonly<Record<string, string>>
}

export type MurcottJournalCaptureRequest = {
  id: number
  kind: 'murcottJournalCapture'
  dbPath: string
  murcottSessionId: string
  platform: NodeJS.Platform
  folderWorkspacePathsById?: Readonly<Record<string, string>>
  resume?: MurcottJournalCaptureResume
}

export type MurcottJournalSqliteRequest =
  | MurcottJournalDiscoverRequest
  | MurcottJournalParseRequest
  | MurcottJournalCaptureRequest

export type MurcottJournalSqliteResponse =
  | {
      id: number
      ok: true
      kind: 'murcottJournalDiscover'
      value: MurcottJournalDiscoverValue
      maxSnapshotMs?: number
    }
  | {
      id: number
      ok: true
      kind: 'murcottJournalParse'
      value: AiVaultSession | null
      maxSnapshotMs?: number
    }
  | {
      id: number
      ok: true
      kind: 'murcottJournalCapture'
      value: MurcottJournalCaptureValue
      maxSnapshotMs?: number
    }
  | { id: number; ok: false; error: string; maxSnapshotMs?: number }

export function isMurcottJournalSqliteRequest(request: {
  kind: string
}): request is MurcottJournalSqliteRequest {
  return (
    request.kind === 'murcottJournalDiscover' ||
    request.kind === 'murcottJournalParse' ||
    request.kind === 'murcottJournalCapture'
  )
}

export function resolveMurcottJournalRecordCwd(
  launchDirectory: string | null,
  workspaceId: string | null,
  workspaceKind: string | null,
  folderWorkspacePathsById?: Readonly<Record<string, string>>
): string | null {
  if (launchDirectory) {
    return launchDirectory
  }
  if (!workspaceId) {
    return null
  }
  if (workspaceKind === 'folder') {
    return extractString(folderWorkspacePathsById?.[workspaceId])
  }
  return splitWorktreeIdForFilesystem(workspaceId)?.worktreePath ?? null
}
