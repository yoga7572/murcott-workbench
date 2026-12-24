// The archive script of a project: runs in a workspace just before it is deleted, to save what should
// outlive it. When it does not succeed the workspace stays, unless the person says to delete it anyway.
import { spawn } from 'node:child_process'
import { RpcError } from '../rpc/host.mjs'
import { sourcePolicy } from './lib/repo-lib.generated.mjs'
import { personsShell, prepare } from './setup.mjs'

// The page waits this long for it before it counts the deletion as failed (archive-hook-removal-gate.ts).
const TIMEOUT = 120_000, KEPT = 4000

export function archiveScript(repo, hooks) {
  const settings = repo.settings.hookSettings, own = settings?.scripts?.archive?.trim() || ''
  const policy = sourcePolicy.resolveHookCommandSourcePolicy(settings?.commandSourcePolicy, { hasLocalScript: Boolean(own) })
  return [policy !== 'local-only' && hooks?.scripts?.archive?.trim(), policy !== 'shared-only' && own].filter(Boolean).join('\n\n')
}

/** Runs it with all it starts, and ends all of it when time is up. `running` holds how to stop it. */
function run(file, cwd, env, timeout, running) {
  return new Promise(resolve => {
    const { MURCOTT_HOST_TOKEN: _token, ...own } = process.env
    const child = spawn(personsShell(), ['-lc', 'exec /usr/bin/env bash "$MURCOTT_ARCHIVE_FILE"'],
      { cwd, env: { ...own, ...env, MURCOTT_ARCHIVE_FILE: file }, detached: true, stdio: ['ignore', 'pipe', 'pipe'] })
    let output = '', stopped = false
    const add = chunk => { output = (output + chunk).slice(-KEPT) }
    child.stdout.on('data', add); child.stderr.on('data', add)
    const stop = () => { stopped = true; try { process.kill(-child.pid, 'SIGKILL') } catch {} }
    const timer = setTimeout(stop, timeout)
    let over = false
    const done = code => {
      if (over) return
      over = true
      clearTimeout(timer); running?.delete(stop)
      child.stdout.destroy(); child.stderr.destroy()
      resolve({ output, ...(stopped || typeof code !== 'number' ? { outcome: 'unverifiable' } : { outcome: 'exited', exitCode: code }) })
    }
    running?.add(stop)
    child.on('error', () => done(null))
    child.on('close', done)
    // What it left running may hold its output open; that does not hold the deletion up.
    child.on('exit', code => setTimeout(done, 1000, code).unref())
  })
}

/** → what to add to the reply; throws, before anything was changed, when the script did not succeed. */
export async function runArchive(git, repo, worktree, script, { force, waived, links = [], timeout = TIMEOUT, running } = {}) {
  // Git is about to refuse this deletion; then nothing has to be archived yet. The links made for the
  // workspace are no change of the person's.
  const ours = links.map(link => ':(exclude,literal)' + link.path)
  if (!force && (await git(worktree.path, ['status', '--porcelain', '--untracked-files=normal', '--', '.', ...ours])).stdout) return {}
  const { file, env } = await prepare(git, repo, worktree, script, 'archive')
  const result = await run(file, worktree.path, env, timeout, running)
  if (result.exitCode === 0) return { archiveHookRan: true }
  if (waived) return { archiveHookOverride: { worktreePath: worktree.path, ...result, overridden: true } }
  // The page finds this refusal by its first words and then offers "Delete Anyway".
  throw new RpcError('worktree_archive_hook_failed', `Archive hook failed for worktree: ${worktree.path} — ${result.outcome === 'exited'
    ? 'exited ' + result.exitCode : 'outcome unverifiable (the hook never reported an exit)'}. Nothing was stopped, deleted or deregistered.` +
    (result.output.trim() ? ' ' + result.output.trim() : ''))
}
