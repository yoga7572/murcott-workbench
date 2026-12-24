import type { AiVaultSession } from '../../../../shared/ai-vault/contracts/ai-vault-types'
import { shouldCaptureFullFirstUserPrompt } from '../../prompts/session-scanner-first-user-prompt'
import { throwIfAiVaultScanCancelled } from '../../scan-lifecycle/ai-vault-scan-cancellation'
import { parseMurcottJournalSessionViaWorker } from './session-scanner-murcott-journal-worker'

/** List metadata only; transcript consumers read journals through readMurcottJournalTranscript. */
export async function parseMurcottJournalSession(args: {
  dbPath: string
  murcottSessionId: string
  platform: NodeJS.Platform
  signal?: AbortSignal
  folderWorkspacePathsById?: Readonly<Record<string, string>>
}): Promise<AiVaultSession | null> {
  throwIfAiVaultScanCancelled(args.signal)
  return parseMurcottJournalSessionViaWorker({
    dbPath: args.dbPath,
    murcottSessionId: args.murcottSessionId,
    platform: args.platform,
    fullFirstUserPrompt: shouldCaptureFullFirstUserPrompt(),
    folderWorkspacePathsById: args.folderWorkspacePathsById,
    signal: args.signal
  })
}
