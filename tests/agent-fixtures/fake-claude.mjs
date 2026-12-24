// Stands for the real CLI: started the same way, runs the hooks of its --settings file the same way
// (a shell command with the event on standard input), and tells the terminal its state the same way.
import { execFileSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { readFileSync, writeFileSync } from 'node:fs'
import { createInterface } from 'node:readline'

const args = process.argv.slice(2), session = randomUUID()
const { hooks } = JSON.parse(readFileSync(args[args.indexOf('--settings') + 1], 'utf8'))
writeFileSync('argv-' + process.env.MURCOTT_SEAT + '.json', JSON.stringify(args))
const says = state => process.stdout.write(`\x1b]7501;state=${state}\x1b\\`)
function fire(name, fields) {
  const event = { session_id: session, transcript_path: '/nowhere/' + session + '.jsonl', cwd: process.cwd(), hook_event_name: name, ...fields }
  for (const { hooks: list } of hooks[name] ?? []) for (const { command } of list) {
    execFileSync('/bin/sh', ['-c', command], { input: JSON.stringify(event) })
  }
}
function turn(prompt) {
  const prompt_id = randomUUID()
  says('working')
  fire('UserPromptSubmit', { prompt_id, prompt })
  setTimeout(() => {
    says('done')
    fire('Stop', { prompt_id, stop_hook_active: false, last_assistant_message: '收到' })
    console.log('answered: ' + prompt)
  }, 1000)
}
says('idle')
fire('SessionStart', { source: 'startup' })
console.log('ready')
if (args.includes('--')) turn(args[args.indexOf('--') + 1])
createInterface({ input: process.stdin }).on('line', turn)
