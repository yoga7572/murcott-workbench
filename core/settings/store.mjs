// What the person set, kept by the host: settings, layout, and what else a page keeps for itself (its
// shortcuts, which hints were closed). A page is a copy of this, so another port or a cleared browser
// changes nothing. Only what differs from the default is written down; reading adds the defaults.
import { accessSync, chmodSync, constants, statSync } from 'node:fs'
import { homedir } from 'node:os'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { launchOptions } from '../agent/options.mjs'
import { RpcError } from '../rpc/host.mjs'
import * as lib from './lib/settings-lib.generated.mjs'

const refuse = sentence => { throw new RpcError('invalid_argument', sentence) }
const isObject = v => v !== null && typeof v === 'object' && !Array.isArray(v)
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b)
const NAME = /^[A-Za-z_][A-Za-z0-9_]{0,99}$/
const LIMIT = 4 * 1024 * 1024 // one value; the largest known, quick commands, may reach 240 KB

// What a new CLI is started with. The Agents page changes these one step at a time (mutateAgentLaunch).
export const LAUNCH_KEYS = ['agentDefaultArgs', 'agentDefaultEnv', 'agentLaunchChoices', 'agentPermissionDefault',
  'agentPermissionOverrides', 'agentCmdOverrides', 'disabledTuiAgents', 'defaultTuiAgent']
// Off until the host can do it, whatever a page wrote.
const NOT_HERE = { artifactSharingEnabled: false, agentSkillSharingEnabled: false, skillsPageAvailable: false }
// The host chooses the conversation, the settings file and the kind of session itself.
const OURS = new Set(['--settings', '--resume', '-r', '--continue', '-c', '--session-id', '--fork-session', '--print', '-p', '--bare',
  '--input-format', '--output-format', '--'])
const AGENTS = new Set(['claude'])

// Checks beside the page's own schema, for what the host itself reads.
const isAgentName = v => typeof v === 'string' && /^[\w-]{1,60}$/.test(v)
const CHECKS = {
  aiVaultCodexHome: v => typeof v==='string' && v.length<=4096 && !/[\u0000-\u001f]/.test(v) &&
    (v==='' || (path.isAbsolute(v) || v.startsWith('~/')) && !v.split(/[\\/]/).includes('..')),
  aiVaultSearch: v => isObject(v) && typeof v.enabled === 'boolean' && (v.historyDays === null ||
    Number.isInteger(v.historyDays) && v.historyDays >= 1 && v.historyDays <= 3650),
  workspaceDir: v => typeof v === 'string' && !v.includes('\0'),
  nestWorkspaces: v => typeof v === 'boolean',
  branchPrefix: v => ['git-username', 'custom', 'none'].includes(v),
  branchPrefixCustom: v => typeof v === 'string' && v.length <= 200,
  // The agent picked last in the new-workspace dialog, and the default it was picked over.
  newWorkspaceAgent: v => isAgentName(v?.agent) && (v.over === null || isAgentName(v.over)),
  terminalDefaultShell: v => typeof v === 'string' && v.length <= 4096 && !v.includes('\0'),
  terminalDefaultShellArgs: v => Array.isArray(v) && v.length <= 100 && v.every(a => typeof a === 'string' && !a.includes('\0')),
  agentPermissionDefault: v => ['own', 'ask', 'accept-edits', 'auto', 'full-access'].includes(v),
  agentDefaultEnv: () => refuse('Change environment variables one at a time on the Agents page.')
}

/** `path` is a file or ':memory:'. `emit` tells open pages which settings changed. */
export function openSettings({ path: file, home = homedir(), platform = process.platform, env = process.env, emit = () => {} }) {
  const db = new DatabaseSync(file)
  // Environment variables for a CLI may be keys.
  if (file !== ':memory:') chmodSync(file, 0o600)
  db.exec(`PRAGMA busy_timeout = 2000;
    CREATE TABLE IF NOT EXISTS kept (kind TEXT NOT NULL, name TEXT NOT NULL, value TEXT NOT NULL, PRIMARY KEY (kind, name)) WITHOUT ROWID`)
  const all = db.prepare('SELECT name, value FROM kept WHERE kind = ? ORDER BY name')
  const put = db.prepare('INSERT INTO kept VALUES (?, ?, ?) ON CONFLICT DO UPDATE SET value = excluded.value')
  const drop = db.prepare('DELETE FROM kept WHERE kind = ? AND name = ?')
  const defaults = { ...lib.getDefaultSettings(home), ...NOT_HERE,
    aiVaultSearch: {enabled:true, historyDays:null},
    ...(env.MURCOTT_WORKSPACES_HOME ? { workspaceDir: env.MURCOTT_WORKSPACES_HOME } : {}) }
  const rows = (kind, read = JSON.parse) => Object.fromEntries(all.all(kind).map(r => [r.name, read(r.value)]))
  let stored = rows('setting')

  function together(work) {
    db.exec('BEGIN IMMEDIATE')
    try { const result = work(); db.exec('COMMIT'); return result } catch (error) { db.exec('ROLLBACK'); throw error }
  }
  const write = (kind, name, value) => {
    const text = JSON.stringify(value)
    if (text.length > LIMIT) refuse(`The setting ${name} is too large to keep.`)
    put.run(kind, name, text)
  }
  function checked(patch, what) {
    if (!isObject(patch)) refuse(`The ${what} to change must be given by name.`)
    for (const name of Object.keys(patch)) if (!NAME.test(name) || name in Object.prototype) refuse(`There is no setting with the name ${JSON.stringify(name.slice(0, 60))}.`)
    return Object.entries(patch).filter(([, value]) => value !== undefined)
  }
  const get = () => ({ ...defaults, ...stored })

  function checkSettings(patch) {
    const entries = checked(patch, 'settings')
    for (const [name, value] of entries) if (CHECKS[name] && !CHECKS[name](value)) refuse(`The setting ${name} cannot have that value.`)
    const parsed = lib.SettingsUpdate.safeParse(Object.fromEntries(entries.filter(([, value]) => value !== null)))
    // Names that schema does not know are the page's own and are kept as they are.
    const wrong = !parsed.success && parsed.error.issues.find(issue => issue.code !== 'unrecognized_keys')
    if (wrong) refuse(`The setting ${wrong.path.join('.') || 'change'} cannot have that value.`)
    const next = { ...get(), ...Object.fromEntries(entries) }
    if (entries.some(([name]) => LAUNCH_KEYS.includes(name))) checkLaunch(next)
    return entries
  }
  // Nothing is kept that the next start would have to leave out.
  function checkLaunch(next) {
    const other = record => Object.entries(record ?? {}).find(([agent, value]) =>
      !AGENTS.has(agent) && (typeof value === 'string' ? value.trim() : Object.keys(value ?? {}).length))?.[0]
    if (Object.values(next.agentCmdOverrides ?? {}).some(v => v?.trim?.()))
      refuse('Murcott starts the CLI your shell finds by its name. A different command cannot be set yet.')
    const unknown = other(next.agentDefaultArgs) ?? other(next.agentDefaultEnv) ?? other(next.agentLaunchChoices)
    if (unknown && !same([next.agentDefaultArgs?.[unknown], next.agentDefaultEnv?.[unknown], next.agentLaunchChoices?.[unknown]],
      [defaults.agentDefaultArgs?.[unknown], defaults.agentDefaultEnv?.[unknown], defaults.agentLaunchChoices?.[unknown]]))
      refuse(`Murcott cannot start the ${unknown} CLI yet, so it cannot use settings for it.`)
    for (const agent of AGENTS) {
      const { launch, permissionMode } = defaultsFor(agent, next)
      launchOptions(agent, { launch, permissionMode })
    }
  }
  function defaultsFor(agent, settings) {
    if (!AGENTS.has(agent)) return { args: [], env: {} }
    const words = lib.tokenizeStartupCommand(settings.agentDefaultArgs?.[agent] ?? '', 'posix')
    if (!words.ok) refuse('The arguments cannot be read. Check that every quote is closed.')
    const ours = words.tokens.find(word => OURS.has(word) || OURS.has(word.split('=')[0]))
    if (ours) refuse(`Murcott sets ${ours.split('=')[0]} itself, so it cannot be one of the arguments.`)
    const vars = settings.agentDefaultEnv?.[agent] ?? {}
    for (const [name, value] of Object.entries(vars)) {
      if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(name) || typeof value !== 'string' || value.includes('\0')) refuse(`${JSON.stringify(name)} cannot be the name of an environment variable.`)
      if (name.startsWith('MURCOTT_')) refuse(`Murcott sets ${name} itself, so it cannot be changed.`)
    }
    const launch = settings.agentLaunchChoices?.[agent], { choice } = lib.resolveAgentPermission(agent, settings)
    return { args: words.tokens, env: { ...vars }, ...(launch ? { launch } : {}), ...(choice === 'own' ? {} : { permissionMode: choice }) }
  }

  // Writes entries and names to be forgotten; answers which settings read differently afterwards.
  function apply(entries, unset = []) {
    const before = get(), next = { ...stored }
    for (const [name, value] of entries) {
      if (same(value, stored[name]) && name in stored) continue
      write('setting', name, value); next[name] = value
    }
    for (const name of unset) { drop.run('setting', name); delete next[name] }
    return { next, keys: [...new Set([...entries.map(([name]) => name), ...unset])].filter(name => !same(before[name], { ...defaults, ...next }[name])) }
  }
  const settle = ({ next, keys }) => { stored = next; if (keys.length) emit({ type: 'settingsChanged', keys }) }
  function update(patch) {
    const entries = checkSettings(patch)
    settle(together(() => apply(entries)))
    return get()
  }

  function setUi(patch, unset = []) {
    const entries = checked(patch, 'layout values')
    for (const [name, value] of entries) write('ui', name, value)
    for (const name of unset) drop.run('ui', name)
  }

  const expand = dir => dir === '~' || dir.startsWith('~/') ? path.join(home, dir.slice(1)) : dir

  return {
    get, update,
    // Kept outside both public settings and UI preferences. Only the desktop window's
    // local directory picker can pair a project with its knowledge folder.
    projectPages: {
      get: id => rows('project-pages')[id] ?? null,
      remember: (id, identity) => write('project-pages', id, identity),
      forget: id => drop.run('project-pages', id)
    },
    /** What a page may read: everything but the values of environment variables. */
    wire() {
      const { agentDefaultEnv, ...rest } = { ...get(), ...NOT_HERE }
      return rest
    },
    ui: () => rows('ui'),
    setUi(patch) { together(() => setUi(patch)); return rows('ui') },
    /** The page counts for itself and sends its count with the rest; here a first use is only never lost. */
    interacted(id, at = Date.now()) {
      if (typeof id !== 'string' || !/^[\w.-]{1,100}$/.test(id) || id in Object.prototype) refuse('There is no feature with that name.')
      const seen = rows('ui').featureInteractions ?? {}
      if (!seen[id]) together(() => setUi({ featureInteractions: { ...seen, [id]: { firstInteractedAt: at, interactionCount: 1 } } }))
      return rows('ui')
    },
    /** All a page starts from. `known` is false until one page has written something. */
    load() {
      const { agentDefaultEnv, ...settings } = stored, ui = rows('ui'), items = rows('item', text => text)
      return { known: [settings, ui, items].some(o => Object.keys(o).length > 0), settings, ui, items }
    },
    /** What a page changed, all of it or nothing. */
    save({ settings = {}, ui = {}, items = {} } = {}) {
      const names = (list = []) => Array.isArray(list) && list.every(n => typeof n === 'string' && NAME.test(n)) ? list : refuse('The names to forget must be a list.')
      const entries = checkSettings(settings.set ?? {}), forget = names(settings.unset), forgetUi = names(ui.unset)
      if (!isObject(items)) refuse('The items to keep must be given by name.')
      if (forget.some(name => LAUNCH_KEYS.includes(name))) refuse('Change launch settings on the Agents page.')
      const done = together(() => {
        const done = apply(entries, forget)
        setUi(ui.set ?? {}, forgetUi)
        for (const [name, value] of Object.entries(items)) {
          if (!/^murcott[\w.:/@-]{0,250}$/.test(name) || (value !== null && typeof value !== 'string') || value?.length > LIMIT) refuse('A page can keep only its own named texts.')
          if (value === null) drop.run('item', name); else put.run('item', name, value)
        }
        return done
      })
      settle(done)
      return { saved: true }
    },
    agentLaunch: () => lib.projectAgentLaunchSettings(get(), platform),
    mutateAgentLaunch(mutation) {
      const parsed = lib.AgentLaunchSettingsMutation.safeParse(mutation)
      if (!parsed.success) refuse('That launch setting cannot be changed this way.')
      const change = parsed.data
      if (change.agent && !AGENTS.has(change.agent) && !['default', 'availability'].includes(change.type))
        refuse(`Murcott cannot start the ${change.agent} CLI yet, so it cannot use settings for it.`)
      let updates
      try { updates = lib.agentLaunchSettingsMutationUpdates(get(), change, platform) }
      catch (error) { refuse(String(error?.message ?? error).replace(/\s+/g, ' ').replace(/\.?$/, '.')) }
      const entries = Object.entries(updates).filter(([, value]) => value !== undefined)
      checkLaunch({ ...get(), ...Object.fromEntries(entries) })
      settle(together(() => apply(entries)))
      return lib.projectAgentLaunchSettings(get(), platform)
    },
    /** For a CLI opened without anything picked for it: { args, env, launch?, permissionMode? }. */
    launchDefaults: agent => defaultsFor(agent, get()),
    /** Where new worktrees go and what their branches begin with. */
    workspaces() {
      const s = get()
      return { workspaceDir: expand(s.workspaceDir), nestWorkspaces: s.nestWorkspaces, branchPrefix: s.branchPrefix, branchPrefixCustom: s.branchPrefixCustom ?? '' }
    },
    /** The program and arguments of a plain terminal, or null for the person's login shell. */
    shell() {
      const s = get(), wanted = expand((s.terminalDefaultShell ?? '').trim())
      if (!wanted) return null
      const places = wanted.includes('/') ? [wanted] : (env.PATH ?? '').split(':').filter(d => d.startsWith('/')).map(d => path.join(d, wanted))
      const found = places.find(p => { try { accessSync(p, constants.X_OK); return path.isAbsolute(p) && statSync(p).isFile() } catch { return false } })
      if (!found) throw new RpcError('shell_not_found', `The shell ${wanted} chosen in Settings was not found. Choose another one under Terminal.`)
      return [found, ...(s.terminalDefaultShellArgs ?? ['-l'])]
    },
    quickCommands: () => get().terminalQuickCommands ?? [],
    changeQuickCommands(params) {
      const parsed = lib.TerminalQuickCommandsUpdate.safeParse(params)
      if (!parsed.success) refuse('That quick command cannot be saved. Check its name and text.')
      const next = lib.applyTerminalQuickCommandMutation(get().terminalQuickCommands ?? [], parsed.data.mutation)
      settle(together(() => apply([['terminalQuickCommands', next]])))
      return next
    },
    markBotAuthor(params) {
      const parsed = lib.PRBotAuthorOverrideUpdate.safeParse(params)
      if (!parsed.success) refuse('An author and whether it is a bot are needed.')
      return update({ prBotAuthorOverrides: lib.applyPRBotAuthorOverride(get().prBotAuthorOverrides, parsed.data.author, parsed.data.isBot) })
    },
    close() { db.close() }
  }
}
