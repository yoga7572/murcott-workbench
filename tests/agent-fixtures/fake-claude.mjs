// Stands for the real CLI: started the same way, runs the hooks of its --settings file the same way
// (a shell command with the event on standard input), and tells the terminal its state the same way.
import { execFileSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { appendFileSync, existsSync, readFileSync, writeFileSync } from 'node:fs'

const args = process.argv.slice(2), resume = args.includes('--resume') ? args[args.indexOf('--resume') + 1] : null
const session = resume ?? randomUUID()
const { MURCOTT_SEAT: seat, FROM_PERSON: person = null, MURCOTT_HOST_TOKEN: token = null } = process.env
appendFileSync('starts.jsonl', JSON.stringify({ seat, session, resume, person, token, args }) + '\n')
// A test puts this file in the working directory: 'gone' (it does not know the conversation) or 'menu'
// (it asks which one, and waits).
const trouble = resume && existsSync('fake-resume') ? readFileSync('fake-resume', 'utf8') : null
if (trouble === 'gone') { console.error('No conversation found with session ID: ' + resume); process.exit(1) }
const { hooks } = JSON.parse(readFileSync(args[args.indexOf('--settings') + 1], 'utf8'))
writeFileSync('argv-' + process.env.MURCOTT_SEAT + '.json', JSON.stringify(args))
const says = state => process.stdout.write(`\x1b]7501;state=${state}\x1b\\`)
const transcript = process.cwd() + '/' + session + '.jsonl'
function record(type, message, extra = {}) {
  appendFileSync(transcript, JSON.stringify({ type, uuid: randomUUID(), isSidechain: false, sessionId: session,
    timestamp: new Date().toISOString(), message: { role: type, ...message }, ...extra }) + '\n')
}
function fire(name, fields) {
  const event = { session_id: session, transcript_path: transcript, cwd: process.cwd(), hook_event_name: name, ...fields }
  for (const { hooks: list } of hooks[name] ?? []) for (const { command } of list) {
    execFileSync('/bin/sh', ['-c', command], { input: JSON.stringify(event) })
  }
}
function turn(prompt) {
  const prompt_id = randomUUID()
  says('working')
  record('user', { content: prompt }, { promptId: prompt_id })
  fire('UserPromptSubmit', { prompt_id, prompt })
  setTimeout(() => {
    record('assistant', { model: 'fixture-only', content: [{ type: 'text', text: '收到' }] })
    says('done')
    fire('Stop', { prompt_id, stop_hook_active: false, last_assistant_message: '收到' })
    console.log('answered: ' + prompt)
  }, 1000)
}
says('idle')
if (trouble === 'menu') console.log('Pick a conversation:')
else {
  fire('SessionStart', { source: resume ? 'resume' : 'startup' })
  console.log('ready')
}
if (args.includes('--')) turn(args[args.indexOf('--') + 1])
// Like the real one it asks for pastes to be marked, so a message of several lines is one message, and
// Enter is what sends it.
let typed = '', paste = false, rest = ''
process.stdout.write('\x1b[?2004h')
process.stdin.setRawMode?.(true)
process.stdin.setEncoding('utf8').on('data', data => {
  for (const part of (rest + data).split(/(\x1b\[20[01]~|\r)/)) {
    if (part === '\x1b[200~' || part === '\x1b[201~') paste = part === '\x1b[200~'
    else if (part === '\r' && !paste) { const text = typed; typed = ''; if (text) turn(text) }
    else typed += part === '\r' ? '\n' : part
  }
  // A mark may come in two pieces.
  rest = /\x1b(\[(2(0[01]?)?)?)?$/.exec(typed)?.[0] ?? ''
  typed = typed.slice(0, typed.length - rest.length)
})
