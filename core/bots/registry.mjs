import { RpcError } from '../rpc/host.mjs'
import { openStore } from './store.mjs'
import { homeCatalog } from './homes.mjs'
import { launchOptions } from '../agent/options.mjs'

const agents = new Set(('claude codex antigravity grok opencode omp pi cursor hermes copilot ' +
  'opencode2 kimi kiro aug goose kilo mimo-code gemini droid qwen-code cline devin codebuddy dsh qoder-cn').split(' '))
const modes = new Set(['ask', 'accept-edits', 'auto', 'full-access'])
export const invalid = field => { throw new RpcError('invalid_params', 'Invalid ' + field + '.') }
const object = v => v !== null && typeof v === 'object' && !Array.isArray(v) &&
  (Object.getPrototypeOf(v) === Object.prototype || Object.getPrototypeOf(v) === null)
function fields(value, allowed, label) {
  if (!object(value)) invalid(label)
  for (const key of Object.keys(value)) if (!allowed.includes(key))
    throw new RpcError('not_supported', 'Unsupported ' + label + ' field: ' + key)
}
const text = (v, max) => typeof v === 'string' && v.length > 0 && v.length <= max && !v.includes('\0')
const idOf = p => {
  if (typeof p.botId !== 'string' || !p.botId.trim()) invalid('botId')
  return p.botId
}
function checkName(name, empty) {
  if (typeof name !== 'string' || /\p{Cc}/u.test(name)) invalid('name')
  const trimmed = name.trim()
  if ((!empty && !trimmed) || trimmed.length > 64) invalid('name')
  return trimmed
}
function look(p, create) {
  for (const [key, re] of [['avatarColor', /^#[0-9a-f]{6}$/], ['avatarOutfit', /^[a-z0-9-]{1,40}$/]]) {
    if (Object.hasOwn(p, key) && !(p[key] === null && !create) &&
        !(typeof p[key] === 'string' && re.test(p[key]))) invalid(key)
  }
  if (Object.hasOwn(p, 'avatar') && p.avatar !== null &&
      (!text(p.avatar, 256) || /\p{Cc}/u.test(p.avatar))) invalid('avatar')
}
function launchFormat(l) {
  if (!object(l) || Object.keys(l).some(k => k !== 'model' && k !== 'options')) invalid('launch')
  if ('model' in l && !text(l.model, 256)) invalid('launch.model')
  if (!('options' in l)) return
  const opts = l.options
  if (!object(opts) || Object.keys(opts).length > 32) invalid('launch.options')
  for (const [k, v] of Object.entries(opts)) {
    if (!text(k, 512) || !text(v, 512) ||
        ['__proto__', 'constructor', 'prototype', 'agentId', 'model', 'permissionMode'].includes(k) ||
        (['effort', 'personality', 'serviceTier'].includes(k) && v.length > 64) ||
        (k === 'fastMode' && !['true', 'false'].includes(v)) ||
        (k === 'interactionMode' && !['default', 'plan'].includes(v))) invalid('launch.options')
  }
}

export function createBots({ db, homesRoot, wantedRoot = null, emit, clock, ids, inUse = () => false, log = () => {} }) {
  if (typeof db !== 'string' || ![emit, clock, ids, inUse].every(fn => typeof fn === 'function'))
    throw new TypeError('Provide db, homesRoot, emit, clock and ids.')
  const store = openStore(db)
  const nextId = () => {
    const id = ids()
    if (typeof id !== 'string' || !id.trim()) throw new TypeError('ids must return a nonempty string.')
    return id
  }
  let catalog
  try { catalog = homeCatalog(store, homesRoot, nextId, { wanted: wantedRoot, log }) } catch (e) { store.close(); throw e }
  const list = () => store.many('SELECT record FROM bot_registry ORDER BY rowid').map(r => JSON.parse(r.record))
  const requireBot = id => {
    const r = store.one('SELECT record FROM bot_registry WHERE id=?', id)
    if (!r) throw new RpcError('bot_not_found', 'No such bot.')
    return JSON.parse(r.record)
  }
  const holder = n => store.one('SELECT id FROM bot_registry WHERE nameKey=?', n.toLowerCase())?.id
  function available(name, id) {
    const taken = holder(name)
    if (taken && taken !== id) throw new RpcError('bot_name_taken', 'That name is already in use.')
    return name
  }
  function newName(name) {
    if (name) return available(name)
    if (!holder('New bot')) return 'New bot'
    for (let i = 2; ; i++) if (!holder('New bot ' + i)) return 'New bot ' + i
  }
  const reposChanged = () => emit({ type: 'reposChanged' })
  const botChanged = () => emit({ type: 'botsChanged', kinds: ['bot'] })
  function create(p) {
    fields(p, ['name','agent','launch','permissionMode','avatar','avatarColor','avatarOutfit'], 'creation')
    const requested = checkName(p.name, true)
    if ('agent' in p && !agents.has(p.agent)) invalid('agent')
    if ('permissionMode' in p && !modes.has(p.permissionMode)) invalid('permissionMode')
    if ('launch' in p) launchFormat(p.launch)
    look(p, true)
    // A pick that the CLI cannot be started with is refused now, not dropped when the bot is opened.
    if ((p.agent ?? 'claude') === 'claude') launchOptions('claude', p)
    const bot = store.write(undo => {
      const name = newName(requested), agent = p.agent ?? 'claude', id = nextId(), at = clock()
      const home = catalog.allocate({ kind: 'bot', ownerId: id, name, agent, at }, undo)
      const b = { ...p, name, agent, id, hostId: 'local', ...home, avatar: p.avatar ?? null, paused: false,
        notifications: { needsPermission: true, taskComplete: true, couldNotFinish: true },
        members: [], slack: null, linear: null, github: null, chatSessionId: null, createdAt: at, updatedAt: at }
      store.exec('INSERT INTO bot_registry VALUES (?,?,?,?)', id, name.toLowerCase(), home.folderWorkspaceId, JSON.stringify(b))
      return b
    })
    reposChanged(); botChanged()
    return bot
  }
  function update(p) {
    fields(p, ['botId','updates'], 'update')
    const id = idOf(p), changes = p.updates
    fields(changes, ['name','paused','avatar','avatarColor','avatarOutfit','sidebarOrder'], 'edit')
    look(changes, false)
    if ('paused' in changes && typeof changes.paused !== 'boolean') invalid('paused')
    // Its place in the side list, as the page counts it.
    if ('sidebarOrder' in changes && !(Number.isSafeInteger(changes.sidebarOrder) && changes.sidebarOrder >= 0)) invalid('sidebarOrder')
    const name = 'name' in changes ? checkName(changes.name, false) : undefined
    const { b, renamed } = store.write(() => {
      const old = requireBot(id)
      if (name !== undefined) available(name, id)
      const b = { ...old, ...changes, name: name ?? old.name, updatedAt: clock() }
      const renamed = b.name !== old.name
      if (renamed) catalog.rename(b.folderWorkspaceId, b.name, b.updatedAt)
      store.exec('UPDATE bot_registry SET record=?,nameKey=? WHERE id=?', JSON.stringify(b), b.name.toLowerCase(), id)
      return { b, renamed }
    })
    if (renamed) reposChanged()
    botChanged()
    return b
  }
  function remove(p) {
    fields(p, ['botId','deleteFolder'], 'deletion')
    const id = idOf(p)
    if ('deleteFolder' in p && typeof p.deleteFolder !== 'boolean') invalid('deleteFolder')
    store.write(() => {
      const b = requireBot(id)
      if (inUse(id) !== false) throw new RpcError('bot_in_use', 'Remove this member from its rooms first.')
      store.exec('DELETE FROM bot_registry WHERE id=?', id)
      store.exec('DELETE FROM bot_chats WHERE botId=?', id)
      catalog.forget(catalog.row(b.folderWorkspaceId), { keepFolder: true })
    })
    reposChanged(); botChanged()
    return { deleted: true }
  }
  // A bot's one-to-one chat: a session id that never changes, and the seat it speaks through now.
  const chats = {
    of(botId) {
      return store.write(() => {
        requireBot(botId)
        // Kept before anything is opened, so an attempt cut short is continued and not repeated.
        store.exec('INSERT INTO bot_chats(botId,sessionId) VALUES (?,?) ON CONFLICT(botId) DO NOTHING', botId, nextId())
        const { sessionId, seatId } = store.one('SELECT * FROM bot_chats WHERE botId=?', botId)
        return { sessionId, seatId }
      })
    },
    bind(botId, seatId) {
      const first = store.write(() => {
        const b = requireBot(botId)
        store.exec('UPDATE bot_chats SET seatId=?,renew=0 WHERE botId=?', seatId, botId)
        const { sessionId } = store.one('SELECT sessionId FROM bot_chats WHERE botId=?', botId)
        if (b.chatSessionId === sessionId) return false
        // The page knows a bot's Home by this field, so it is only filled in once the chat is there.
        store.exec('UPDATE bot_registry SET record=? WHERE id=?',
          JSON.stringify({ ...b, chatSessionId: sessionId, updatedAt: clock() }), botId)
        return true
      })
      if (first) botChanged()
    },
    // The permission mode its CLI is started with from now on; null goes back to the person's own settings.
    // `renew`: does its CLI still have to be started again for it.
    permission(botId, mode, renew = true) {
      store.write(() => {
        const { permissionMode: _old, ...b } = requireBot(botId)
        store.exec('UPDATE bot_registry SET record=? WHERE id=?',
          JSON.stringify({ ...b, ...(mode ? { permissionMode: mode } : {}), updatedAt: clock() }), botId)
        store.exec('UPDATE bot_chats SET renew=? WHERE botId=?', renew ? 1 : 0, botId)
      })
      botChanged()
    },
    renewing: () => store.many('SELECT botId,seatId FROM bot_chats WHERE renew=1'),
    seatOf: sessionId => store.one('SELECT seatId FROM bot_chats WHERE sessionId=?', sessionId)?.seatId ?? null,
    sessionOf: seatId => store.one('SELECT sessionId FROM bot_chats WHERE seatId=?', seatId)?.sessionId ?? null
  }
  return {
    chats,
    create, list, update, delete: remove,
    roster: { list: () => list().map(({ id, name, hostId, agent, avatar, avatarColor, avatarOutfit, paused }) =>
      ({ id, name, hostId, agent, avatar, avatarColor: avatarColor ?? null, avatarOutfit: avatarOutfit ?? null, paused })) },
    homes: {
      create(input) {
        fields(input, ['name','groupId'], 'room home')
        const name = checkName(input.name, false), ownerId = input.groupId
        if (typeof ownerId !== 'string' || !ownerId.trim()) invalid('groupId')
        const home = store.write(undo => catalog.allocate({ kind:'room', ownerId, name, at:clock() }, undo))
        reposChanged()
        return home
      },
      remove(id) {
        if (typeof id !== 'string' || !id.trim()) invalid('folderWorkspaceId')
        const removed = store.write(() => {
          const r = catalog.row(id)
          if (!r) return false
          if (r.ownerKind !== 'room') throw new RpcError('not_supported', 'Delete bot homes through the registry.')
          catalog.forget(r)
          return true
        })
        if (removed) reposChanged()
      },
      pathOf: id => typeof id === 'string' ? catalog.pathOf(id) : null,
      nameOf: id => typeof id === 'string' ? catalog.nameOf(id) : null
    },
    noteFolder(id, change) {
      const { folder, changed } = store.write(() => catalog.note(id, change, clock))
      if (changed) reposChanged()
      return folder
    },
    folders: catalog.folders, groups: catalog.groups, close: store.close
  }
}
