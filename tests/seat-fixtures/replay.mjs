import assert from 'node:assert/strict'
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { fixture } from './driver.mjs'

const samples = readFileSync(new URL('hook-samples-real.jsonl', import.meta.url),'utf8')
  .trimEnd().split('\n').map(line => JSON.parse(line))
const facts = (idle,turn,status) => ({alive:true,idle,turn,status})
const timelines = {
  permission: {
    hooks:[4970,17181,20517,20819,27499,28405],
    terms:[[3757,facts(null,null,null)], [4363,facts(false,0,'idle')], [13774,facts(true,0,'idle')],
      [17182,facts(false,0,'working')], [20820,facts(false,1,'blocked')], [25382,facts(false,1,'working')],
      [28406,facts(true,2,'done')]],
    send:17180
  },
  subagent: {
    // No relative SessionStart in the terminal trace: infer it from the first submit and envelope times.
    hooks:[null,71549,73368,73369,73369,74588,75378,75405,77961,77961,77961],
    terms:[[71244,facts(false,0,'working')], [77966,facts(true,1,'done')]],
    send:71236
  }
}
export async function replay(t, name, inspect, extras = []) {
  const x = fixture(t, true, {eventTimeoutMs:300000})
  x.add('s1')
  const rows = samples.filter(row => row.case === name).sort((a,b) => a.at-b.at)
  const line = timelines[name], submit = rows.find(row => row.event.hook_event_name === 'UserPromptSubmit')
  const base = submit.at - line.hooks[rows.indexOf(submit)]
  assert.equal(rows.length, line.hooks.length)
  const steps = rows.map((row,i) => ({time:line.hooks[i] ?? row.at-base, row, i}))
  for (const [time,fact] of line.terms) steps.push({time, fact})
  steps.push({time:line.send, send:true}, ...extras)
  let now = 100
  for (const step of steps.sort((a,b) => a.time-b.time)) {
    const clock = base + step.time
    x.elapse(clock-now); now = clock
    if (step.fact) Object.assign(x.states.get('s1'),step.fact)
    if (step.row) writeFileSync(join(x.spool, String(step.i).padStart(6,'0')+'.json'),JSON.stringify(step.row))
    if (step.send) x.enqueue(submit.event.prompt,{},'s1')
    if (step.queue) x.enqueue('下一句',{},'s1')
    const { warnings } = await x.tick()
    assert.deepEqual(warnings,[])
    inspect({step, s:x.seat('s1'), items:x.rows('s1'), sent:x.sent, prompt:submit.event.prompt, clock})
  }
  return x
}
