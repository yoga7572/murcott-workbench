// What the CLI asked the person, and what the person's answer looks like to the CLI. Nothing here
// decides: every reply is one the person chose on the card.
const text = v => typeof v === 'string' && v.trim() ? v : null
const obj = v => v !== null && typeof v === 'object' && !Array.isArray(v)

// The CLI's own proposal for "do not ask this again", kept for this session only. Its proposals to change
// the permission mode or to open more folders are left out: the button says neither.
export function sessionRules(suggestions) {
  return (Array.isArray(suggestions) ? suggestions : []).filter(s => obj(s) && s.type === 'addRules' && s.behavior === 'allow' &&
    Array.isArray(s.rules) && s.rules.length && s.rules.every(r => obj(r) && text(r.toolName)))
    .map(s => ({ ...s, destination:'session' }))
}

// The questions of an AskUserQuestion, each with the address the card and its answer name it by; null
// when they are not of the known shape, and then only the terminal can take the answer.
export function questionsOf(input) {
  if (!obj(input) || !Array.isArray(input.questions) || !input.questions.length || input.questions.length > 4) return null
  const all = input.questions.map((q, i) => {
    const said = obj(q) && text(q.question)
    if (!said || !Array.isArray(q.options) || q.options.some(o => !obj(o) || !text(o.label))) return null
    const id = 'q' + (i + 1)
    return { id, question:q.question, header:text(q.header), multiSelect:q.multiSelect === true,
      options:q.options.map((o, n) => ({ id:id + ':choice-' + (n + 1), label:o.label, description:text(o.description) })) }
  })
  return all.every(Boolean) && new Set(all.map(q => q.question)).size === all.length ? all : null
}

// The CLI files an answer under the question's own words. A question passed over is left out; null when
// nothing was answered, or the answer does not fit the questions.
export function answersFor(input, answers) {
  const questions = questionsOf(input), out = {}, seen = new Set()
  if (!questions || !Array.isArray(answers)) return null
  for (const a of answers) {
    const q = questions.find(q => q.id === a.questionId), other = text(a.other)
    if (!q || seen.has(q.id) || a.attachments?.length) return null
    seen.add(q.id)
    const labels = a.optionIds.map(id => q.options.find(o => o.id === id)?.label)
    if (labels.some(l => l === undefined) || new Set(labels).size !== labels.length) return null
    const all = [...labels, ...(other ? [other.trim()] : [])]
    if (!all.length) continue
    if (!q.multiSelect && all.length > 1) return null
    out[q.question] = q.multiSelect ? all : all[0]
  }
  return Object.keys(out).length ? out : null
}

// `reply`: { kind: allow | allowForSession | answers | deny | dismiss | terminal, … }. The words of a
// refusal reach the model as its reason. Null: this request cannot be answered so.
export function replyText(ask, reply) {
  const say = decision => JSON.stringify({ hookSpecificOutput:{ hookEventName:'PermissionRequest', decision } })
  switch (reply.kind) {
    case 'terminal': return ''
    case 'allow': return ask.kind === 'question' ? null : say({ behavior:'allow' })
    case 'allowForSession': return ask.rules.length ? say({ behavior:'allow', updatedPermissions:ask.rules }) : null
    case 'answers': return ask.kind === 'question' && reply.answers
      ? say({ behavior:'allow', updatedInput:{ ...ask.input, answers:reply.answers } }) : null
    case 'deny': return say({ behavior:'deny', message:text(reply.feedback)
      ? 'The user denied this action and said:\n' + reply.feedback.trim() : 'User denied this action.' })
    case 'dismiss': return say({ behavior:'deny', interrupt:true, message:ask.kind === 'question'
      ? 'The user dismissed these questions without answering. End your turn and wait for them.' : 'User denied this action.' })
    default: return null
  }
}

// The tool that has run is the one that was asked about. A question's input comes back with the answers in it.
export function sameCall(ask, e) {
  if (ask.tool !== e.tool_name || (ask.agentId ?? null) !== (text(e.agent_id) ?? null)) return false
  const plain = v => { if (!obj(v)) return JSON.stringify(v); const { answers, annotations, ...rest } = v; return JSON.stringify(rest) }
  return plain(ask.input) === plain(e.tool_input)
}
