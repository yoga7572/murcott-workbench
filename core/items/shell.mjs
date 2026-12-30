const flags = {
  'item.add': ['title', 'description', 'done-means', 'status', 'retry-request'],
  'item.list': ['status', 'all', 'limit', 'cursor'],
  'item.show': ['after'],
  'request.show': []
}
const words = { planned: 'Planned', in_progress: 'In progress', waiting: 'Waiting', needs_you: 'Needs you', done: 'Done', canceled: 'Canceled' }
const stored = s => {
  if (s === 'in-progress') return 'working'
  if (s === 'needs-you') return 'needs_you'
  return s
}
export function itemCommand(argv) {
  const args = [...argv], prefix = args.shift()
  const noun = prefix === 'bot' ? args.shift() : null
  const command = noun === 'item' ? 'item.' + args.shift() : noun ? 'bot ' + noun :
    prefix === 'request' ? 'request.' + args.shift() : prefix
  if (!(noun === 'item' || prefix === 'request') || !Object.hasOwn(flags, command)) throw Error(`${command}: command not there yet.`)
  const params = {}, seen = new Set(), positional = command.endsWith('.show')
  let ref, id
  while (args.length) {
    const arg = args.shift()
    if (!arg.startsWith('--')) {
      if (!positional || ref !== undefined) throw Error('Unexpected argument: ' + arg)
      ref = arg
      continue
    }
    const [name, ...inline] = arg.slice(2).split('=')
    if (!['json', ...flags[command]].includes(name)) throw Error('Unknown flag --' + name)
    if (seen.has(name)) throw Error('Repeated flag --' + name)
    seen.add(name)
    if (['json', 'all'].includes(name)) {
      if (inline.length) throw Error('No value for --' + name)
      if (name === 'all') params.all = true
      continue
    }
    const value = inline.length ? inline.join('=') : args[0]?.startsWith('--') ? undefined : args.shift()
    if (value === undefined) throw Error('Missing --' + name)
    if (name === 'retry-request') id = value
    else if (name === 'done-means') params.doneMeans = value
    else if (name === 'limit') {
      if (!/^\d+$/.test(value) || !Number.isSafeInteger(Number(value)) || Number(value) < 1) throw Error('Invalid --limit')
      params.limit = Number(value)
    } else if (name === 'status') {
      const statuses = command === 'item.list' ? value.split(',') : [value]
      const allowed = command === 'item.list' ? ['planned', 'in-progress', 'waiting', 'needs-you', 'done', 'canceled'] : ['planned', 'in-progress']
      if (statuses.some(s => !allowed.includes(s))) throw Error('Invalid --status')
      if (command === 'item.list') params.statuses = statuses.map(stored)
      else params.status = stored(statuses[0])
    } else params[name] = value
  }
  if (command === 'item.add' && params.title === undefined) throw Error('Missing --title')
  if (positional && !ref) throw Error('Missing item or request id.')
  if (positional) params[command === 'request.show' ? 'id' : 'item'] = ref
  return { command, params, id, retry: id !== undefined, write: command === 'item.add' }
}
const actor = (e, item) => e.actor.kind === 'bot' ? (e.actor.botId === item.owner.botId ? '' : e.actor.name ?? e.actor.botId) :
  e.actor.kind === 'owner' ? (e.actor.person?.name ?? 'Owner') : 'Murcott'
const happened = e => {
  if (e.kind === 'status') return [words[e.data.from], '→', words[e.data.to], e.data.note].filter(Boolean).join(' ')
  if (e.kind === 'snoozed' && e.data.until) return 'until ' + new Date(e.data.until).toISOString()
  if (e.kind === 'edited') return Object.keys(e.data.fields ?? {}).join(', ')
  return e.data.text ?? e.data.title ?? e.data.note
}
const line = item => [`item ${item.number}`, words[item.status], item.title.replace(/\s+/g, ' ').trim(), item.chat.title ?? 'Home Chat'].join(' · ')
export function itemText(command, result) {
  if (command === 'item.add') return (result.item ? line(result.item) : 'item ' + result.uid) + (result.created ? '' : ' · already added')
  if (command === 'item.list') return [...(result.items.length ? result.items.map(line) : [result.botName + ' has no items here.']),
    ...(result.nextCursor ? ['More: --cursor ' + result.nextCursor] : [])].join('\n')
  if (command === 'request.show') return [result.id, result.outcome, result.result?.number ? 'item ' + result.result.number : result.error?.message].filter(Boolean).join(' · ')
  const { item, events } = result
  return [line(item), 'Version: ' + item.version, item.description ?? '', 'Done means: ' + (item.doneMeans ?? ''), '',
    ...events.map(e => [e.id, actor(e, item), e.kind, happened(e),
      e.data.startedIn].filter(Boolean).join(' · ')), ...(result.nextCursor ? ['More: --after ' + result.nextCursor] : [])].join('\n')
}
