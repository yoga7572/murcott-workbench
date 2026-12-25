// Shared, disposable two-branch history. Each RPC goes through the real repository registration.
import assert from 'node:assert/strict'
import { join } from 'node:path'
import { projects, scratch } from './git-scratch.mjs'

export async function setup(t) {
  const place = scratch(t), root = place.repository('app'), page = projects(t, place)
  const { repo } = await page.ask('repo.add', { path: root })
  const worktree = repo.id + '::' + root
  const git = (...args) => place.git(root, ...args)
  const write = (file, content) => place.write(join(root, file), content)
  const commit = (message = 'change') => { git('add', '-A'); git('commit', '-qm', message); return git('rev-parse', 'HEAD') }
  function diverge(file = 'a.txt', { main = 'on main', side = 'on side' } = {}) {
    git('switch', '-qc', 'side')
    write(file, side); const theirs = commit('side change')
    git('switch', '-q', 'main')
    write(file, main); const ours = commit('main change')
    return { theirs, ours }
  }
  const merge = () => assert.throws(() => git('merge', 'side'))
  const call = (name, p = {}) => page.ask('git.' + name, { worktree, ...p })
  const raw = (name, p = {}) => page.raw('git.' + name, { worktree, ...p })
  const status = () => call('status', { includeLineStats: false, includeUpstreamStatus: false })
  return { place, root, page, worktree, git, write, commit, diverge, merge, call, raw, status }
}
