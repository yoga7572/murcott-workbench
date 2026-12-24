// "Demo data" is lit by the first answer that comes from a recording, from the example project or from
// the last layer's guess. In general use nothing may light it: each method here was seen in the real
// page's requests on the screen it stands under.
import test from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { startHost } from '../core/rpc/main.mjs'
import { assemble } from '../core/rpc/assemble.mjs'

const GENERAL_USE = {
  'the window opens': ['status.get', 'settings.get', 'settings.getAgentLaunch', 'preferences.load', 'ui.get', 'ui.recordFeatureInteraction',
    'runtime.clientEvents.subscribe~', 'layout.subscribe~', 'accounts.list', 'accounts.subscribe~', 'agentActivity.marks', 'agentActivity.orchestration',
    'agentCliUpdate.check', 'agentCliUpdate.subscribe~', 'agentSession.createSupport', 'agentSession.restartResumable', 'pairedServerAsks.list', 'pairedServerAsks.servers',
    'host.gitBash.isAvailable', 'host.pwsh.isAvailable', 'host.wsl.isAvailable', 'host.wsl.listDistros', 'ssh.listRemovedTargetLabels', 'ssh.listTargetSummaries',
    'jira.status', 'jira.readStatus', 'linear.status', 'bitbucket.status', 'skills.discover', 'skills.planBundledMurcott', 'workspaceCleanup.reportUnsavedEditors', 'stats.summary'],
  'the list of projects at the left': ['repo.list', 'projectGroup.list', 'folderWorkspace.list', 'worktree.detectedList', 'worktree.lineageList',
    'project.list', 'projectHostSetup.list', 'github.repoSlug', 'github.prForBranch'],
  'the card "Add a setup script"': ['repo.hooksCheck', 'repo.setupScriptImports'],
  'an open project: files and changes at the right': ['files.readDir', 'files.listAll', 'files.watch~', 'git.status', 'git.upstreamStatus', 'git.branchCompare', 'git.checkIgnored',
    'hostedReview.forBranch', 'hostedReview.getCreationEligibility'],
  'a terminal and the + menu': ['session.tabs.list', 'session.tabs.listAll', 'session.tabs.subscribe~', 'session.tabs.subscribeAll~', 'session.tabs.createTerminal',
    'terminal.list', 'terminal.multiplex~', 'preflight.detectAgents', 'preflight.refreshAgents'],
  'the window opens on the tab of an agent that has stopped, which counts as reading it': ['agentActivity.mark'],
  'the chat of a bot': ['bots.list', 'bots.roster', 'bots.groups.list', 'bots.activity', 'bots.chatTree', 'bots.chats.own', 'bots.items.owner.list',
    'bots.upNext.unseen', 'bots.tools.list', 'bots.access.list', 'agentSession.modelCatalog'],
  'the dialog for a new worktree': ['repo.baseRefDefault', 'repo.searchRefs', 'repo.sparsePresets', 'repo.issueCommandRead', 'worktree.listRetiredNames',
    'github.listWorkItems', 'github.countWorkItems', 'gitlab.listWorkItems'],
  'the resource panel': ['diagnostics.memory', 'terminalDaemon.limit', 'workspacePorts.scan'],
  'Settings': ['settings.update', 'preferences.save', 'ui.set', 'preflight.check', 'agentHooks.getClaudeSideloadPolicy', 'aiVault.listSessions', 'google.status', 'bots.composio.key',
    'mcpServers.list', 'mcpServers.problems', 'mcpServers.sessions.stale']
}

function openHost(t, options = {}) {
  const dir = realpathSync(mkdtempSync(path.join(tmpdir(), 'general-use-'))); t.after(() => rmSync(dir, { recursive: true, force: true }))
  mkdirSync(path.join(dir, 'static')); writeFileSync(path.join(dir, 'static/index.html'), '<!doctype html>')
  const stateDir = path.join(dir, 'state'), env = { HOME: dir, PATH: process.env.PATH, MURCOTT_TERMINALS: 'echo' }
  return startHost({ token: 'general-use-token', staticDir: path.join(dir, 'static'), stateDir,
    register: host => { options.watch?.(host); return assemble(host, { stateDir, env }) } }).then(started => {
    t.after(() => started.close())
    return { ...started, dir }
  })
}

test('general use lights no "Demo data": none of its methods is answered from a recording, an example or a guess', async t => {
  const { host, dir } = await openHost(t)
  const got = new Map(), client = host.connection({ sendText: text => { const m = JSON.parse(text); if (!got.has(m.id)) got.set(m.id, m) }, sendBinary() {}, close() {} })
  let n = 0
  const ask = async (name, params) => {
    const id = String(++n), stream = name.endsWith('~'), method = name.replace('~', '')
    await client.onText(JSON.stringify({ id, method, params, ...(stream ? { stream } : {}) }))
    return got.get(id)
  }
  const repo = path.join(dir, 'project'); mkdirSync(repo)
  const git = (...args) => execFileSync('git', ['-c', 'user.name=a', '-c', 'user.email=a@example.com', ...args], { cwd: repo, stdio: 'ignore' })
  git('init', '-b', 'main'); writeFileSync(path.join(repo, 'a.txt'), 'a\n'); git('add', '.'); git('commit', '-m', 'first')
  assert.equal((await ask('repo.add', { path: repo, kind: 'git' })).ok, true)
  const { id } = (await ask('repo.list')).result.repos[0], worktree = `id:${id}::${repo}`

  for (const [screen, names] of Object.entries(GENERAL_USE)) for (const name of names) {
    // Asked about nothing, and about the person's own project: the two are let through differently.
    for (const params of [undefined, { repo: id, repoId: id, worktree }]) {
      await ask(name, params)
      const { source } = host.calls().find(call => call.method === name.replace('~', ''))
      assert.ok(['real', 'empty'].includes(source), `${name} (${screen}) is answered from: ${source}`)
    }
  }
})

test('the page gets the shape it reads where there is nothing to tell', async t => {
  const { host } = await openHost(t)
  const got = [], client = host.connection({ sendText: text => got.push(JSON.parse(text)), sendBinary() {}, close() {} })
  const ask = async method => { await client.onText(JSON.stringify({ id: method, method, params: {} })); return got.find(m => m.id === method) }
  assert.deepEqual((await ask('github.listWorkItems')).result.items, [])
  assert.deepEqual((await ask('gitlab.listWorkItems')).result.items, [])
  assert.deepEqual((await ask('mcpServers.list')).result.servers, [])
  assert.deepEqual((await ask('aiVault.listSessions')).result.sessions, [])
  assert.equal((await ask('jira.readStatus')).result.connected, false)
  assert.equal((await ask('bitbucket.status')).result.configured, false)
  // Not something the host can say: the page then goes its own way, as with an older host.
  assert.equal((await ask('terminalDaemon.limit')).error.code, 'method_not_found')
  // What was read is kept with the page's own settings (ui.set), as with a host from before these marks.
  assert.equal((await ask('agentActivity.mark')).error?.code, 'method_not_found')
})

// Recorded, and still answered from the recording when asked. No screen of this version asks for them;
// whoever builds such a screen gives the method a handler, or reads its answer and lists it in absent.mjs.
const NOT_DONE = {
  'accounts.antigravityChatAuthDetect': 'settings.accounts is not shown', 'accounts.antigravityChatAuthGet': 'settings.accounts is not shown',
  'accounts.antigravityChatSignInSubscribe': 'settings.accounts is not shown', 'accounts.antigravityList': 'settings.accounts is not shown',
  'accounts.antigravityLoginSubscribe': 'settings.accounts is not shown', 'accounts.listData': 'settings.accounts is not shown',
  'agentSession.subscribeStatus': 'real with a terminal backend (core/session/rpc.mjs); without one no chat can be opened',
  'bots.import.sources': 'bots.import is not shown',
  'github.rateLimit': 'settings.apiBudget is not shown', 'gitlab.rateLimit': 'settings.apiBudget is not shown',
  'managedRuntime.subscribe': 'asked only where the host claims it can install a CLI (managed-runtime capability); this one does not',
  'mcpServers.discover': 'settings.mcp-servers is not shown',
  'usage.call': 'settings.stats is not shown'
}

test('every recorded method is answered for real, holds nothing, or is on the list of what is not done', async t => {
  const real = new Set()
  await openHost(t, { watch: host => {
    for (const kind of ['method', 'stream']) {
      const register = host[kind]
      host[kind] = (name, handler) => { real.add(name); return register(name, handler) }
    }
  } })
  const { saysNothing } = await import('../core/rpc/absent.mjs')
  const tape = new URL('../core/rpc/tape/', import.meta.url)
  const recorded = new Set(readdirSync(tape).filter(name => name.endsWith('.jsonl')).flatMap(name =>
    readFileSync(new URL(name, tape), 'utf8').split('\n').filter(Boolean).map(line => JSON.parse(line).method).filter(Boolean)))
  assert.ok(recorded.size > 50)
  const open = [...recorded].filter(name => !real.has(name) && !saysNothing(name)).sort()
  assert.deepEqual(open.filter(name => !NOT_DONE[name]), [], 'recorded, and nobody has looked at them')
  assert.deepEqual(Object.keys(NOT_DONE).filter(name => !open.includes(name)), [], 'done: take these off the list')
})
