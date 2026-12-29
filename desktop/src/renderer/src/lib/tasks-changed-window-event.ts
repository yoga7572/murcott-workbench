import {
  normalizeExecutionHostId,
  type ExecutionHostId
} from '../../../shared/execution-host/execution-host'

const TASKS_CHANGED_EVENT = 'murcott:tasks-changed'

/** A project's task line changed on its host. `project` null: any of them may have, as after a reconnect. */
export function emitTasksChangedWindowEvent(hostId: ExecutionHostId, project: string | null): void {
  window.dispatchEvent(new CustomEvent(TASKS_CHANGED_EVENT, { detail: { hostId, project } }))
}

export function onTasksChanged(
  listener: () => void,
  hostId: ExecutionHostId,
  project: string
): () => void {
  const handle = (event: Event): void => {
    const detail: unknown = event instanceof CustomEvent ? event.detail : undefined
    if (
      detail &&
      typeof detail === 'object' &&
      'hostId' in detail &&
      typeof detail.hostId === 'string' &&
      normalizeExecutionHostId(detail.hostId) === hostId &&
      'project' in detail &&
      (detail.project === null || detail.project === project)
    ) {
      listener()
    }
  }
  window.addEventListener(TASKS_CHANGED_EVENT, handle)
  return () => window.removeEventListener(TASKS_CHANGED_EVENT, handle)
}
