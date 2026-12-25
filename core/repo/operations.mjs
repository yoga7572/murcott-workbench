// Repository mutations run in the same worktree lane as stage and commit. All operands are data.
import { lstat } from 'node:fs/promises'
import path from 'node:path'
import { RpcError } from '../rpc/host.mjs'
import { gitReason, mustGit } from './git.mjs'
import { alone, COMMIT_TIMEOUT } from './index.mjs'
import { adminDir, indexObservation, rebaseDir, runIdentity, smallFile } from './operation-state.mjs'
import { parseStatus, pausedOperation } from './status.mjs'
import { writablePath } from './write.mjs'

const oid = /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/i
const invalid = message => new RpcError('invalid_argument', message)
const refuse = message => new RpcError('git_refused', message)
const quiet = (git, root, ref) => git(root, ['rev-parse', '--verify', '--quiet', '--end-of-options', ref]).then(r => r.code === 0 ? r.stdout.trim() : null)
const head = (git, root) => quiet(git, root, 'HEAD^{commit}')
const branch = (git, root) => git(root, ['branch', '--show-current']).then(r => r.stdout.trim())
const message = r => r.stopped ? 'Git did not finish in time.' : [r.stderr, r.stdout].filter(v => v?.trim()).join('\n').trim() || gitReason(r)
const writer = (git, root, args) => git.run(root, args, { timeout: COMMIT_TIMEOUT, keep: 256 * 1024, waitForWriters: true })
const ok = r => r.code === 0 && !r.stopped
const checked = async run => { const r = await run; if (!ok(r)) throw refuse(message(r)); return r }
const names = text => text.split('\0').filter(Boolean)
const autoConflict = s => /Applying autostash resulted in conflicts|local changes are stashed, however applying them\s+resulted in conflicts|could not apply autostash/i.test(s)
const rows = async (git, root) => parseStatus(await mustGit(git, root, ['status', '--porcelain=v2', '-z', '--untracked-files=all', '--no-renames'])).entries
const compareStop = (a, b) => a && b && ['head', 'step', 'incarnation'].every(k => typeof a[k] === 'string' && a[k] && a[k] === b[k])

// Both a file/directory collision and an exact name can replace a local copy.
function intersects(tracked, loose) {
  const key = p => process.platform === 'darwin' ? p.normalize('NFD').toLowerCase() : p
  const files = new Set(tracked.map(key)), dirs = new Set()
  for (const f of files) for (let i = f.indexOf('/'); i >= 0; i = f.indexOf('/', i + 1)) dirs.add(f.slice(0, i))
  return loose.some(raw => {
    const f = key(raw.replace(/\/$/, ''))
    if (files.has(f) || dirs.has(f)) return true
    for (let i = f.indexOf('/'); i >= 0; i = f.indexOf('/', i + 1)) if (files.has(f.slice(0, i))) return true
    return false
  })
}
const ignored = async (git, root) => names(await mustGit(git, root, ['ls-files', '--others', '--ignored', '--exclude-standard', '-z']))
const affected = async (git, root, commit) => names(await mustGit(git, root,
  ['diff-tree', '--no-commit-id', '--name-only', '-r', '-z', '--root', '-m', '--no-renames', commit, '--']))

async function operationFiles(git, root, op, dir) {
  if (op !== 'merge') {
    const marker = { 'cherry-pick': 'CHERRY_PICK_HEAD', revert: 'REVERT_HEAD', rebase: 'REBASE_HEAD' }[op]
    const id = await quiet(git, root, marker + '^{commit}')
    return id ? new Set(await affected(git, root, id)) : new Set()
  }
  const incoming = (await smallFile(dir, 'MERGE_HEAD'))?.split(/\s+/) ?? []
  const paths = new Set()
  for (const id of incoming) {
    if (!oid.test(id)) continue
    const base = await git(root, ['merge-base', 'HEAD', id])
    if (base.code !== 0) continue
    for (const f of names(await mustGit(git, root, ['diff-tree', '--no-commit-id', '--name-only', '-r', '-z',
      '--no-renames', base.stdout.trim(), id, '--']))) paths.add(f)
  }
  return paths
}

const indexEntry = (git, root, file) => mustGit(git, root, ['ls-files', '--stage', '-z', '--', ':(literal)' + file])
async function resolveConflict(git, root, p, resolved) {
  const file = writablePath(p.filePath), spec = ':(literal)' + file
  const row = parseStatus(await mustGit(git, root, ['status', '--porcelain=v2', '-z', '--untracked-files=no', '--', spec]))
    .entries.find(e => e.path === file && e.conflictKind)
  if (!row) throw refuse('The selected file is no longer in conflict.')
  const info = await lstat(path.join(root, file)).catch(e => { if (e.code === 'ENOENT') return null; throw e })
  if (info && !info.isFile() && !info.isSymbolicLink()) throw refuse('This conflict is not a file.')
  const deleted = !info || row.status === 'deleted'
  const allowed = deleted ? ['keep_deletion'] : ['deleted_by_us', 'deleted_by_them'].includes(row.conflictKind)
    ? ['keep_file', 'keep_deletion'] : ['mark_resolved']
  if (!allowed.includes(p.resolution) || row.submoduleRoot) throw refuse('The resolution no longer matches this file. Refresh the conflict list.')
  const op = await pausedOperation(git, root), dir = await adminDir(git, root), id = await runIdentity(dir, op)
  if (p.resolution === 'keep_deletion') {
    await checked(writer(git, root, ['rm', '--force', '--quiet', '--', spec]))
  } else {
    await checked(writer(git, root, ['add', '--', spec]))
  }
  if (id && id === await runIdentity(dir, op)) {
    if (resolved.get(root)?.id !== id) {
      if (resolved.size >= 128) resolved.delete(resolved.keys().next().value)
      resolved.set(root, { id, entries: new Map() })
    }
    const seen = resolved.get(root).entries
    if (seen.size < 1024) seen.set(file, await indexEntry(git, root, file))
  }
  return { ok: true }
}
async function completeMerge(git, root) {
  if (await pausedOperation(git, root) !== 'merge') return { success: false, errorCode: 'noMergeInProgress', error: 'There is no merge in progress.' }
  const r = await writer(git, root, ['commit', '--no-edit', '--cleanup=strip'])
  return ok(r) ? { success: true } : { success: false, error: message(r) }
}
async function active(git, root) {
  const op = await pausedOperation(git, root)
  if (op !== 'unknown') return op
  const dir = await adminDir(git, root)
  return (await rebaseDir(dir)) ? 'git am' : null
}
async function guard(git, root, op, expected) {
  if (await pausedOperation(git, root) !== op) throw refuse('There is no ' + op + ' in progress.')
  if (expected === undefined) return
  const current = await runIdentity(await adminDir(git, root), op)
  if (typeof expected !== 'string' || !current || expected !== current)
    throw refuse('MURCOTT_OPERATION_RUN_CHANGED: The operation changed after Abort was chosen. Nothing was aborted.')
}
const unapplied = async (git, root, dir, op) => !(await smallFile(dir, op === 'revert' ? 'REVERT_HEAD' : 'CHERRY_PICK_HEAD')) &&
  (await smallFile(dir, 'sequencer/abort-safety')) === await head(git, root)
async function finishingEmpty(git, root, op, r, stage) {
  if (r.stopped || !/^(?:nothing (?:added )?to commit|no changes added to commit)\b|previous cherry-pick is now empty/im.test(message(r))) return false
  const dirty = await rows(git, root)
  if (dirty.some(e => e.area === 'staged' || e.conflictKind)) return false
  const now = await active(git, root)
  const dir = await adminDir(git, root)
  if (!now) return !(await lstat(path.join(dir, 'sequencer')).catch(() => null))
  if (now !== op || !(await quiet(git, root, op === 'revert' ? 'REVERT_HEAD' : 'CHERRY_PICK_HEAD'))) return false
  // Never skip a resolution or another step in a queued sequence. Leave ambiguous cases to the person.
  if (await lstat(path.join(dir, 'sequencer')).catch(() => null)) return false
  if (stage === 'continue' && dirty.length) return false
  if (dirty.some(e => e.area !== 'untracked')) return false
  await checked(writer(git, root, [op, '--skip']))
  return true
}
async function applyCommit(git, root, p, op) {
  if (typeof p.commitId !== 'string' || !oid.test(p.commitId)) throw invalid('Expected a full git object id.')
  const inProgress = await active(git, root)
  if (inProgress) return { outcome: 'refused', message: 'Finish or abort the ' + inProgress + ' in progress first.' }
  const what = await git(root, ['cat-file', '-t', p.commitId])
  if (what.code !== 0 || what.stdout.trim() !== 'commit') return { outcome: 'refused', message: 'The selected object is not a commit.' }
  const parents = (await mustGit(git, root, ['show', '-s', '--no-show-signature', '--format=%P', p.commitId, '--'])).trim().split(/\s+/)
  if (parents.length > 1) return { outcome: 'refused', message: 'A merge commit needs a mainline parent. Choose it in a terminal.' }
  const hidden = await ignored(git, root)
  if (hidden.length && intersects(await affected(git, root, p.commitId), hidden))
    return { outcome: 'refused', message: 'An ignored local file is in the way. Move it before applying this commit.' }
  const before = await head(git, root)
  const r = await writer(git, root, [op, '--no-edit', p.commitId])
  const after = await head(git, root)
  if (after && after !== before) return { outcome: ok(r) ? 'landed' : 'landed-with-warning', commitId: after, branch: await branch(git, root),
    ...(!ok(r) ? { message: message(r) } : {}) }
  if (!ok(r) && await finishingEmpty(git, root, op, r, 'apply')) return { outcome: 'empty' }
  if (await active(git, root) === op && (await rows(git, root)).some(e => e.conflictKind)) return { outcome: 'conflicted' }
  return { outcome: 'refused', message: message(r) }
}

async function recover(git, root, p, abort, resolved) {
  if (!['cherry-pick', 'revert'].includes(p.operation)) throw invalid('Expected cherry-pick or revert.')
  const op = p.operation
  if (abort) return abortOperation(git, root, p, op, resolved)
  await guard(git, root, op)
  if (await unapplied(git, root, await adminDir(git, root), op)) throw refuse('This step was not applied. Continuing would skip it.')
  const r = await writer(git, root, [op, '--continue'])
  if (ok(r)) return { ok: true }
  if (await finishingEmpty(git, root, op, r, 'continue')) return { outcome: 'empty' }
  throw refuse(message(r))
}
async function abortOperation(git, root, p, op, resolved) {
  await guard(git, root, op, p.expectedRunIdentity)
  // Rebase abort can hard-reset unrelated edits. Never silently discard work outside current conflicts.
  const dirty = await rows(git, root)
  const dir = await adminDir(git, root)
  const changed = dirty.filter(e => !e.conflictKind && e.area !== 'untracked')
  if (changed.length) {
    const touched = await operationFiles(git, root, op, dir)
    const id = await runIdentity(dir, op)
    const proof = id && resolved.get(root)?.id === id ? resolved.get(root).entries : null
    const auto = await quiet(git, root, 'AUTO_MERGE^{tree}')
    const altered = auto && new Set(names(await mustGit(git, root,
      ['diff', '--cached', '--no-ext-diff', '--no-textconv', '--no-renames', '--name-only', '-z', auto, '--'])))
    const staged = new Set(changed.filter(e => e.area === 'staged').map(e => e.path))
    for (const e of changed) {
      // Except for a rebase, git keeps an edit that is only in the working copy of a file the operation left alone.
      if (op !== 'rebase' && e.area === 'unstaged' && !touched.has(e.path) && !staged.has(e.path)) continue
      // A file touched by the merge may since have been restaged with personal edits. A name is not proof.
      if (e.area === 'staged' && touched.has(e.path) && ((altered && !altered.has(e.path)) ||
          (proof?.has(e.path) && proof.get(e.path) === await indexEntry(git, root, e.path)))) continue
      throw refuse('The workspace has other staged or unstaged changes. Save them before aborting.')
    }
  }
  const loose = [...await ignored(git, root), ...dirty.filter(e => e.area === 'untracked').map(e => e.path)]
  if (loose.length) {
    let target
    if (op === 'rebase') {
      const d = await rebaseDir(dir)
      target = d && await smallFile(dir, d.name + '/orig-head')
    } else {
      target = op !== 'merge' ? await smallFile(dir, 'sequencer/head') : null
      target ??= await head(git, root)
    }
    if (!target || !oid.test(target)) throw refuse('The original commit cannot be verified.')
    if (intersects(names(await mustGit(git, root, ['ls-tree', '-rz', '--name-only', target])), loose))
      throw refuse('An untracked or ignored file is in the way. Move it before aborting.')
  }
  await guard(git, root, op, p.expectedRunIdentity)
  await checked(writer(git, root, [op, '--abort']))
  return { ok: true }
}

async function readStop(git, root, dir) {
  const d = await rebaseDir(dir)
  const read = file => d ? smallFile(dir, d.name + '/' + file) : null
  const onto = await read('onto'), orig = await read('orig-head'), id = d && await runIdentity(dir, 'rebase')
  const ref = await read('head-name')
  return { stop: { head: await head(git, root), step: (await read('msgnum')) ?? (await read('next')),
    incarnation: onto && orig && id ? [id, onto, orig].join(':') : null },
    branch: ref?.startsWith('refs/heads/') ? ref.slice(11) : null, onto, orig, id }
}
async function inspectStop(git, root, dir) {
  const before = await readStop(git, root, dir), priorIndex = await indexObservation(dir)
  const check = await git(root, ['diff', '--cached', '--quiet', 'HEAD', '--'])
  const after = await readStop(git, root, dir), nowIndex = await indexObservation(dir)
  if (!compareStop(before.stop, after.stop) || !priorIndex || priorIndex !== nowIndex || ![0, 1].includes(check.code))
    return { outcome: 'failed', messageCode: 'rebaseStateChanged', message: 'The rebase changed. Inspect it again.' }
  return { outcome: 'inspected', stop: after.stop, branch: after.branch, indexObservation: nowIndex, hasStagedChanges: check.code === 1 }
}
async function startRebase(git, root, p, provenance) {
  const ref = p.baseRef
  if (typeof ref !== 'string' || !ref || ref.startsWith('-') || /[\0\r\n]/.test(ref)) throw invalid('Invalid base ref.')
  if (await active(git, root)) throw refuse('Finish the operation already in progress before rebasing.')
  const base = await quiet(git, root, ref + '^{commit}'), before = await head(git, root), on = await branch(git, root)
  if (!base || !before || !on) throw refuse('A checked-out branch and a local base commit are required.')
  const hidden = await ignored(git, root)
  if (hidden.length && intersects(names(await mustGit(git, root, ['ls-tree', '-rz', '--name-only', base])), hidden))
    throw refuse('An ignored local file is in the way. Move it before rebasing.')
  const up = await quiet(git, root, '@{upstream}^{commit}')
  const integrated = up && (await git(root, ['merge-base', '--is-ancestor', up, before])).code === 0 ? up : null
  provenance.delete(root)
  const r = await writer(git, root, ['rebase', '--no-update-refs', base])
  if (await pausedOperation(git, root) === 'rebase') {
    const s = await readStop(git, root, await adminDir(git, root))
    if (s.id && integrated && s.onto === base && s.orig === before && s.branch === on) provenance.set(root, { id: s.id, branch: on, integrated })
    throw refuse(ok(r) ? 'The rebase is paused.' : message(r))
  }
  if (!ok(r)) throw refuse(message(r))
  return { ...(integrated ? { integratedUpstreamOid: integrated, headOid: await head(git, root) } : {}),
    ...(autoConflict(message(r)) ? { autostashConflict: true } : {}) }
}
async function continueRebase(git, root, p, provenance) {
  const action = p.action === undefined ? 'continue' : p.action
  if (!['inspect', 'continue'].includes(action)) throw invalid('Expected inspect or continue.')
  if (await pausedOperation(git, root) !== 'rebase') return { outcome: 'not_rebasing' }
  const dir = await adminDir(git, root)
  const seen = await inspectStop(git, root, dir)
  if (action === 'inspect' || seen.outcome !== 'inspected') return seen
  const { stop, branch: on, indexObservation: observation } = seen
  if (!compareStop(stop, p.expected)) return { outcome: 'stale', branch: on, stop }
  const unmerged = () => mustGit(git, root, ['ls-files', '-u', '-z']).then(Boolean)
  // Some versions of Git silently advance an empty step. Return the observation instead of dropping it.
  if (!seen.hasStagedChanges && !await unmerged()) return { outcome: 'empty', stop, branch: on, indexObservation: observation }
  const before = await readStop(git, root, dir)
  if (!compareStop(p.expected, before.stop) || await indexObservation(dir) !== observation)
    return { outcome: 'stale', stop: before.stop, branch: before.branch }
  const backend = await rebaseDir(dir)
  if (backend?.name === 'rebase-merge') {
    const todo = await smallFile(dir, 'rebase-merge/git-rebase-todo')
    if (todo === null || /^(?:exec|x)\s/m.test(todo)) return { outcome: 'failed', stop: before.stop, branch: on,
      message: 'This rebase has unreadable steps or a shell command. Inspect it in your terminal.' }
  }
  const proof = provenance.get(root)
  const r = await writer(git, root, ['rebase', '--continue']), msg = message(r)
  if (await pausedOperation(git, root) !== 'rebase') {
    provenance.delete(root)
    if (!ok(r)) return { outcome: 'failed', message: msg, branch: on }
    const conflict = autoConflict(msg)
    return { outcome: conflict ? 'completed_autostash_conflict' : 'completed', branch: on, ...(conflict ? { message: msg } : {}),
      ...(proof && proof.id === before.id && proof.branch === on && await branch(git, root) === on
        ? { integratedUpstreamOid: proof.integrated, headOid: await head(git, root) } : {}) }
  }
  const after = await readStop(git, root, dir)
  const advanced = stop.step !== after.stop.step || stop.head !== after.stop.head
  return { outcome: ok(r) ? 'stopped' : advanced && await unmerged() ? 'conflicted' : 'failed', stop: after.stop, message: msg, branch: on }
}

export function registerOperations({ both, moving, inRepository }) {
  const provenance = new Map(), resolved = new Map()
  const writes = {
    resolveConflict: (g, r, p) => resolveConflict(g, r, p, resolved), completeMerge,
    abortMerge: (g, r, p) => abortOperation(g, r, p, 'merge', resolved),
    cherryPick: (g, r, p) => applyCommit(g, r, p, 'cherry-pick'),
    revert: (g, r, p) => applyCommit(g, r, p, 'revert'),
    sequencerContinue: (g, r, p) => recover(g, r, p, false, resolved),
    sequencerAbort: (g, r, p) => recover(g, r, p, true, resolved),
    rebaseFromBase: (g, r, p) => startRebase(g, r, p, provenance),
    abortRebase: async (g, r, p) => { const result = await abortOperation(g, r, p, 'rebase', resolved); provenance.delete(r); return result }
  }
  for (const [name, run] of Object.entries(writes))
    both('git.' + name, moving((g, r, p) => alone(r, name === 'completeMerge', () => run(g, r, p))))
  const inspect = inRepository((g, r, p) => alone(r, false, () => continueRebase(g, r, p, provenance)))
  const advance = moving((g, r, p) => alone(r, false, () => continueRebase(g, r, p, provenance)))
  both('git.continueRebase', (p, ctx) => (p?.action === 'inspect' ? inspect : advance)(p, ctx))
  both('git.rebaseAutoStash', inRepository(async (g, r) =>
    ({ autoStash: (await g(r, ['config', '--bool', '--get', '--default=false', 'rebase.autoStash'])).stdout.trim() === 'true' })))
}
