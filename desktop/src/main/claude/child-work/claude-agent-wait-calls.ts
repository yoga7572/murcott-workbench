import { BoundedMap } from '../../../shared/collections/bounded-map'
import {
  MURCOTT_ORCHESTRATION_WAIT_COMMAND,
  MURCOTT_ORCHESTRATION_WORKER_START_COMMAND,
  runsMurcottOrchestrationWait,
  runsMurcottOrchestrationWorkerStart
} from '../../../shared/cli/murcott-cli-invocations'
import {
  claudeRecord,
  claudeToolUses,
  readClaudeMessageEnvelope
} from '../structured/journal/claude-structured-item-translation'

/** Bash calls for `murcott-shell orchestration check --wait` or `worker-start`, by tool_use_id, until their task starts. */
export class ClaudeAgentWaitCalls {
  // A foreground call never starts a task (or is moved to the background later), so bound what waits for one.
  private readonly pending = new BoundedMap<string, string>({ maxEntries: 256 })

  observe(message: Record<string, unknown>): void {
    const envelope = readClaudeMessageEnvelope(message)
    for (const tool of envelope ? claudeToolUses(envelope) : []) {
      const cmd = claudeRecord(tool.input)?.command
      if (runsMurcottOrchestrationWait(cmd)) {
        this.pending.set(tool.id, MURCOTT_ORCHESTRATION_WAIT_COMMAND)
      } else if (runsMurcottOrchestrationWorkerStart(cmd)) {
        this.pending.set(tool.id, MURCOTT_ORCHESTRATION_WORKER_START_COMMAND)
      }
    }
  }

  take(toolUseId: string | undefined): string | undefined {
    const command = toolUseId === undefined ? undefined : this.pending.get(toolUseId)
    if (command !== undefined) {
      this.pending.delete(toolUseId!)
    }
    return command
  }

  clear(): void {
    this.pending.clear()
  }
}
