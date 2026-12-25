// What a CLI leaves running after its turn, such as a test run or a dev server. It ends with the CLI.
// Each is { id, type, description }. The command itself is not kept: it may hold a secret.
const OVER = new Set(['completed', 'failed', 'killed', 'stopped', 'cancelled'])
const text = (v, most) => typeof v === 'string' && v.trim() ? [...v.trim().replace(/\s+/gu, ' ')].slice(0, most).join('') : null
const row = (id, type, description) => ({ id, type: text(type, 40) ?? 'task', description: text(description, 160) })

// `background_tasks` of a Stop. One without a word on how it is doing counts as running.
export const stillRunning = tasks => tasks.filter(t => typeof t?.id === 'string' && t.id && !OVER.has(t.status))
  .map(t => row(t.id, t.type, t.description))

// A command that was started in the background, or sent there: the CLI's answer names it.
export function startedInBackground(event) {
  const id = event?.tool_response?.backgroundTaskId
  return typeof id === 'string' && id ? row(id, 'shell', event.tool_input?.description) : null
}
