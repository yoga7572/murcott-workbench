// The setup script of a project: run once in every new workspace, in a terminal the person can watch.
// Their own script (project settings) simply runs. One that comes with the repository (murcott.yaml) is
// somebody else's program, so it runs only when the page sends the hash of exactly these commands as
// approved. The page shows them, asks, and remembers the answer; the host remembers no approval itself.
import { createHash } from 'node:crypto'
import { constants } from 'node:fs'
import { mkdir, open, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { RpcError } from '../rpc/host.mjs'
import { mustGit } from './git.mjs'
import { setupConfig, sourcePolicy, yaml } from './lib/repo-lib.generated.mjs'

const FILE = 'murcott.yaml', LARGEST = 256 * 1024

const parse = text => text === null ? { exists: false, hooks: null } : { exists: true, hooks: yaml.parseMurcottYaml(text) }
/** The file as it lies in a workspace. A link is not followed: it could lead anywhere. */
export async function hooksIn(root) {
  const file = await open(path.join(root, FILE), constants.O_RDONLY | constants.O_NOFOLLOW).catch(() => null)
  if (!file) return parse(null)
  try {
    const info = await file.stat()
    return parse(info.isFile() && info.size <= LARGEST ? await file.readFile('utf8') : null)
  } finally { await file.close() }
}
/** The file as a branch has it, before there is a workspace of that branch. */
export async function hooksAt(git, repoPath, commit) {
  const answer = await git(repoPath, ['show', '--end-of-options', `${commit}:${FILE}`], { maxOutput: LARGEST }).catch(() => ({ code: -1 }))
  return parse(answer.code === 0 ? answer.stdout : null)
}

/** What would run: { local, shared, content, hash }. `content` is all that an approval covers. */
function scripts(repo, hooks) {
  const settings = repo.settings.hookSettings, own = settings?.scripts?.setup?.trim() || ''
  const policy = sourcePolicy.resolveHookCommandSourcePolicy(settings?.commandSourcePolicy, { hasLocalScript: Boolean(own) })
  const content = policy === 'local-only' ? '' : setupConfig.getSetupTrustContent(hooks)
  return { local: policy === 'shared-only' ? '' : own, shared: policy === 'local-only' ? '' : hooks?.scripts?.setup?.trim() || '', content,
    hash: content && createHash('sha256').update(content).digest('hex') }
}

/** Refuses before anything is made when the project wants to be asked each time and nobody was. */
export function mustBeDecided(repo, hooks, decision) {
  const policy = repo.settings.hookSettings?.setupRunPolicy ?? 'run-by-default', { local, content } = scripts(repo, hooks)
  if (policy === 'ask' && (local || content) && !['run', 'skip'].includes(decision)) {
    throw new RpcError('setup_decision_required', 'Setup decision required for this repository')
  }
}

/**
 * What to do with setup in a new workspace whose own murcott.yaml is `hooks`:
 * { receipt, script?, mismatch?, warning? }. Only a `script` is to be run.
 */
export function planSetup(repo, hooks, { setupDecision, approvedSetupHash, approvedSetupHashes } = {}) {
  const { local, shared, content, hash } = scripts(repo, hooks), policy = repo.settings.hookSettings?.setupRunPolicy ?? 'run-by-default'
  const requested = ['run', 'skip'].includes(setupDecision) ? setupDecision : 'inherit'
  const receipt = state => ({ requested, hookFound: Boolean(local || content), startupPolicy: 'start-immediately', state })
  if (!local && !content) return { receipt: receipt('not_configured') }
  if (requested === 'skip' || (requested === 'inherit' && policy !== 'run-by-default')) return { receipt: receipt('skipped') }
  if (content && ![approvedSetupHash, ...Array.isArray(approvedSetupHashes) ? approvedSetupHashes : []].includes(hash)) {
    // Its own script waits as well: the two belong together, and both run once this one is approved.
    return { receipt: { ...receipt('skipped'), unapprovedSharedSetupSkipped: true }, mismatch: { contentHash: hash, scriptContent: content } }
  }
  const script = [shared, local].filter(Boolean).join('\n\n')
  const notes = [
    hooks?.defaultTabs?.some(tab => tab.command?.trim()) && content && 'Murcott cannot open the terminals of defaultTabs in murcott.yaml yet; only the setup script runs.',
    (repo.settings.hookSettings?.setupAgentStartupPolicy ?? hooks?.setupAgentStartupPolicy) === 'wait-for-setup' &&
      'Murcott cannot hold an agent back until setup is done yet; the two start side by side.'].filter(Boolean)
  return { receipt: receipt(script ? 'running' : 'not_configured'), ...(script ? { script } : {}), ...(notes.length ? { warning: notes.join('\n') } : {}) }
}

// The script's end stays on the screen, and the tab goes on as a shell. Ctrl-C ends the script only.
const LINE = `trap : INT
/usr/bin/env bash "$MURCOTT_SETUP_FILE"; c=$?
if [ $c = 0 ]; then printf '\\nMurcott: setup is done.\\n'; else printf '\\nMurcott: setup stopped with exit code %s.\\n' "$c"; fi
unset MURCOTT_SETUP_FILE MURCOTT_SETUP_LINE
exec "$MURCOTT_SETUP_SHELL" -il`

/** Writes a script next to git's own files of this workspace. → { file, env }, with the names scripts know. */
export async function prepare(git, repo, worktree, script, kind) {
  const file = (await mustGit(git, worktree.path, ['rev-parse', '--path-format=absolute', '--git-path', `murcott/${kind}-runner.sh`])).replace(/\n$/, '')
  await mkdir(path.dirname(file), { recursive: true })
  await writeFile(file, `#!/usr/bin/env bash\nset -e\n${script}\n`, { mode: 0o700 })
  const name = path.basename(worktree.path)
  return { file, env: {
    MURCOTT_ROOT_PATH: repo.path, MURCOTT_WORKTREE_PATH: worktree.path, MURCOTT_WORKSPACE_NAME: name, MURCOTT_WORKSPACE_ID: worktree.id,
    MURCOTT_WORKTREE_ID: worktree.id, CONDUCTOR_ROOT_PATH: repo.path, CONDUCTOR_WORKSPACE_PATH: worktree.path, CONDUCTOR_WORKSPACE_NAME: name } }
}
export const personsShell = () => process.env.SHELL || '/bin/zsh'
/** → what the setup terminal runs: { argv, env }. */
export async function setupRun(git, repo, worktree, script, { shell = personsShell() } = {}) {
  const { file, env } = await prepare(git, repo, worktree, script, 'setup')
  // Through the person's login shell, so that their node, python and the like are found.
  return { argv: [shell, '-ilc', 'exec /bin/bash -c "$MURCOTT_SETUP_LINE"'],
    env: { ...env, MURCOTT_SETUP_FILE: file, MURCOTT_SETUP_LINE: LINE, MURCOTT_SETUP_SHELL: shell } }
}
