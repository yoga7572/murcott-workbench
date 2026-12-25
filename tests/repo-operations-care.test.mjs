import assert from 'node:assert/strict'
import { chmodSync, existsSync, lstatSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import test from 'node:test'
import { setup } from './repo-fixtures/operation-scratch.mjs'

test('a failed pick preserves dirty tracked files and reports the failure to the window', async t => {
  const { git, write, commit, call, page, root } = await setup(t)
  git('switch', '-qc', 'side'); write('a.txt', 'side'); const id = commit()
  git('switch', '-q', 'main'); write('a.txt', 'uncommitted')
  const before = git('rev-parse', 'HEAD'), notice = page.announced.length
  assert.equal((await call('cherryPick', { commitId: id })).outcome, 'refused')
  assert.equal(git('rev-parse', 'HEAD'), before)
  assert.equal(readFileSync(join(root, 'a.txt'), 'utf8'), 'uncommitted')
  assert.ok(page.announced.slice(notice).some(e => e.type === 'worktreesChanged'))
})

test('an ignored local copy is not overwritten by a pick adding its name', async t => {
  const { git, write, commit, call, root } = await setup(t)
  write('.gitignore', 'local-cache\n'); commit()
  git('switch', '-qc', 'side'); write('local-cache', 'tracked in side')
  git('add', '-f', '--', 'local-cache'); const source = commit()
  git('switch', '-q', 'main'); write('local-cache', 'my ignored copy')
  const before = git('rev-parse', 'HEAD')
  assert.equal((await call('cherryPick', { commitId: source })).outcome, 'refused')
  assert.equal(git('rev-parse', 'HEAD'), before)
  assert.equal(readFileSync(join(root, 'local-cache'), 'utf8'), 'my ignored copy')
})

test('a resolved conflict may be aborted, but not at the cost of unrelated staged changes', async t => {
  const { diverge, merge, call, raw, status, root, git, write } = await setup(t)
  const { ours } = diverge(); merge()
  const expectedRunIdentity = (await status()).operationRunIdentity
  write('a.txt', 'resolution')
  await call('resolveConflict', { filePath: 'a.txt', resolution: 'mark_resolved' })
  write('other', 'keep this'); git('add', 'other')
  assert.equal((await raw('abortMerge', { expectedRunIdentity })).ok, false)
  assert.equal(git('show', ':other'), 'keep this')
  git('restore', '--staged', 'other')
  await call('abortMerge', { expectedRunIdentity })
  assert.equal(git('rev-parse', 'HEAD'), ours)
  assert.equal(readFileSync(join(root, 'other'), 'utf8'), 'keep this')
  assert.equal((await status()).conflictOperation, 'unknown')
})

test('a rebase abort protects unrelated modified tracked files and original untracked names', async t => {
  const { git, write, commit, raw, status, root } = await setup(t)
  write('private', 'base'); commit()
  git('switch', '-qc', 'side'); write('a.txt', 'side'); commit()
  git('switch', '-q', 'main'); write('a.txt', 'main'); commit()
  write('future', 'committed in later step'); commit()
  await raw('rebaseFromBase', { baseRef: 'side' })
  const p = { expectedRunIdentity: (await status()).operationRunIdentity }
  write('private', 'my unsaved file')
  assert.equal((await raw('abortRebase', p)).ok, false)
  assert.equal(readFileSync(join(root, 'private'), 'utf8'), 'my unsaved file')
  git('restore', 'private')
  write('future', 'local replacement')
  assert.equal((await raw('abortRebase', p)).ok, false)
  assert.equal(readFileSync(join(root, 'future'), 'utf8'), 'local replacement')
  assert.equal((await status()).conflictOperation, 'rebase')
})

test('resolution uses literal names including dash, newline and pathspec characters, never a folder', async t => {
  const { diverge, merge, call, raw, git, write, root } = await setup(t)
  const file = '-dir/line\n[1]'
  diverge(file); merge()
  const before = git('ls-files', '-u')
  for (const filePath of ['-dir', '-dir/*', '../outside', '.git/index'])
    assert.equal((await raw('resolveConflict', { filePath, resolution: 'mark_resolved' })).ok, false)
  assert.equal(git('ls-files', '-u'), before)
  write(file, 'chosen')
  await call('resolveConflict', { filePath: file, resolution: 'mark_resolved' })
  assert.equal(git('ls-files', '-u'), '')
  assert.equal(readFileSync(join(root, file), 'utf8'), 'chosen')
})

test('binary resolution stages exact bytes and refuses deletion while both versions are present', async t => {
  const { diverge, merge, raw, call, write, git, root } = await setup(t)
  const file = 'binary'
  diverge(file, { main: Buffer.from([0, 1, 2]), side: Buffer.from([0, 3, 4]) }); merge()
  assert.equal((await raw('resolveConflict', { filePath: file, resolution: 'keep_deletion' })).ok, false)
  const bytes = Buffer.from([0, 126, 0, 13]); write(file, bytes)
  await call('resolveConflict', { filePath: file, resolution: 'mark_resolved' })
  assert.equal(git('rev-parse', ':' + file), git('hash-object', file))
  assert.deepEqual(readFileSync(join(root, file)), bytes)
})

for (const resolution of ['keep_file', 'keep_deletion']) test('modify/delete: ' + resolution, async t => {
  const { git, write, commit, call, raw, root } = await setup(t)
  git('switch', '-qc', 'side'); git('rm', 'a.txt'); commit()
  git('switch', '-q', 'main'); write('a.txt', 'keep me'); commit()
  assert.throws(() => git('merge', 'side'))
  assert.equal((await raw('resolveConflict', { filePath: 'a.txt', resolution: 'mark_resolved' })).ok, false)
  await call('resolveConflict', { filePath: 'a.txt', resolution })
  assert.equal(existsSync(join(root, 'a.txt')), resolution === 'keep_file')
  assert.equal(git('ls-files', '-u'), '')
})

test('missing identity and a refusing commit hook both leave the merge pending', async t => {
  const { diverge, merge, call, status, git, write, root } = await setup(t)
  diverge(); merge(); write('a.txt', 'resolved'); git('add', 'a.txt')
  const before = git('rev-parse', 'HEAD')
  git('config', 'user.useConfigOnly', 'true'); git('config', '--unset', 'user.name'); git('config', '--unset', 'user.email')
  assert.equal((await call('completeMerge')).success, false)
  git('config', 'user.name', 'fixture'); git('config', 'user.email', 'fixture@example.invalid')
  write('.git/hooks/pre-commit', '#!/bin/sh\necho hook-refused >&2\nexit 1\n')
  chmodSync(join(root, '.git/hooks/pre-commit'), 0o700)
  const r = await call('completeMerge')
  assert.equal(r.success, false); assert.match(r.error, /hook-refused/)
  assert.equal((await status()).conflictOperation, 'merge'); assert.equal(git('rev-parse', 'HEAD'), before)
})

test('empty pick is not a landed commit and leaves no sequencer marker', async t => {
  const { git, call, status } = await setup(t)
  git('commit', '--allow-empty', '-qm', 'empty')
  const id = git('rev-parse', 'HEAD')
  assert.equal((await call('cherryPick', { commitId: id })).outcome, 'empty')
  assert.equal(git('rev-parse', 'HEAD'), id)
  assert.equal((await status()).conflictOperation, 'unknown')
})

test('neither action invents a parent of a merge commit', async t => {
  const { git, write, commit, call } = await setup(t)
  git('switch', '-qc', 'side'); write('b', 'side'); commit()
  git('switch', '-q', 'main'); write('c', 'main'); commit(); git('merge', '-qm', 'both', 'side')
  const commitId = git('rev-parse', 'HEAD')
  for (const method of ['cherryPick', 'revert']) assert.equal((await call(method, { commitId })).outcome, 'refused')
  assert.equal(git('rev-parse', 'HEAD'), commitId)
})

test('linked worktree uses its own admin directory and does not abort the main checkout', async t => {
  const { place, root, page, git, diverge, worktree } = await setup(t)
  diverge(); const linked = join(place.dir, 'linked')
  git('worktree', 'add', '-qb', 'linked', linked)
  assert.ok(lstatSync(join(linked, '.git')).isFile())
  assert.throws(() => place.git(linked, 'merge', 'side'))
  const target = worktree.slice(0, worktree.indexOf('::')) + '::' + linked
  const seen = await page.ask('git.status', { worktree: target })
  assert.ok(seen.operationRunIdentity)
  assert.equal((await page.raw('git.abortMerge', { worktree, expectedRunIdentity: seen.operationRunIdentity })).ok, false)
  await page.ask('git.abortMerge', { worktree: target, expectedRunIdentity: seen.operationRunIdentity })
  assert.equal(place.git(linked, 'ls-files', '-u'), '')
  assert.equal(existsSync(join(root, '.git', 'MERGE_HEAD')), false)
})

test('an empty rebase stop remains exactly the same stop; it is never silently skipped', async t => {
  const { git, call, raw, diverge } = await setup(t)
  diverge(); await raw('rebaseFromBase', { baseRef: 'side' })
  git('checkout', '--ours', '--', 'a.txt'); git('add', '--', 'a.txt')
  const s = await call('continueRebase', { action: 'inspect' })
  assert.equal(s.hasStagedChanges, false)
  const result = await call('continueRebase', { expected: s.stop })
  assert.equal(result.outcome, 'empty'); assert.deepEqual(result.stop, s.stop)
  assert.deepEqual((await call('continueRebase', { action: 'inspect' })).stop, s.stop)
})

test('rebase will not report a successful landing when autostash failed to reapply cleanly', async t => {
  const { git, write, commit, call } = await setup(t)
  git('switch', '-qc', 'side'); write('a.txt', 'side change'); commit()
  git('switch', '-q', 'main'); write('other', 'main'); commit()
  git('config', 'rebase.autoStash', 'true'); write('a.txt', 'uncommitted local')
  const r = await call('rebaseFromBase', { baseRef: 'side' })
  assert.equal(r.autostashConflict, true)
  assert.notEqual(git('stash', 'list'), '')
})

test('merge abort cannot overwrite an ignored copy recreated at a path the merge removed', async t => {
  const { git, write, commit, raw, status, root } = await setup(t)
  write('.gitignore', 'saved-copy\n'); write('saved-copy', 'original')
  git('add', '-f', 'saved-copy'); commit()
  git('switch', '-qc', 'side'); git('rm', 'saved-copy'); write('a.txt', 'side'); commit()
  git('switch', '-q', 'main'); write('a.txt', 'main'); commit()
  assert.throws(() => git('merge', 'side'))
  write('saved-copy', 'unsaved copy')
  const expectedRunIdentity = (await status()).operationRunIdentity
  const response = await raw('abortMerge', { expectedRunIdentity })
  assert.equal(response.ok, false)
  assert.equal(readFileSync(join(root, 'saved-copy'), 'utf8'), 'unsaved copy')
  assert.equal((await status()).conflictOperation, 'merge')
})

test('staging a personal edit over a cleanly merged file does not authorize abort to discard it', async t => {
  const { git, write, commit, raw, status, root } = await setup(t)
  write('b', 'start'); commit(); git('switch', '-qc', 'side')
  write('b', 'clean incoming'); write('a.txt', 'side'); commit()
  git('switch', '-q', 'main'); write('a.txt', 'main'); commit()
  assert.throws(() => git('merge', 'side'))
  write('b', 'personal edit over merge'); git('add', '--', 'b')
  const result = await raw('abortMerge', { expectedRunIdentity: (await status()).operationRunIdentity })
  assert.equal(result.ok, false); assert.equal(git('show', ':b'), 'personal edit over merge')
  assert.equal(readFileSync(join(root, 'b'), 'utf8'), 'personal edit over merge')
})

test('an unrelated edit that git keeps does not stand in the way of an abort', async t => {
  const { diverge, merge, call, write, commit, place, root, git } = await setup(t)
  write('notes.txt', 'first\n'); commit('notes')
  const { theirs } = diverge(); write('notes.txt', 'mine\n')
  merge()
  await call('abortMerge')
  assert.equal(readFileSync(join(root, 'notes.txt'), 'utf8'), 'mine\n')
  assert.equal(git('status', '--porcelain'), 'M notes.txt')
  assert.equal((await call('cherryPick', { commitId: theirs })).outcome, 'conflicted')
  await call('sequencerAbort', { operation: 'cherry-pick' })
  assert.equal(readFileSync(join(root, 'notes.txt'), 'utf8'), 'mine\n')
  assert.equal((await call('status')).conflictOperation, 'unknown')
})
