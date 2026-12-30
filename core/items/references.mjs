// These are documentary references delivered by the parent, not owner events.
// The sourceQuestion is a location, never a match against the question's prose.
const present = value => typeof value === 'string' && value.trim().length > 0
const record = value => value !== null && typeof value === 'object' && !Array.isArray(value)
function complete(card, ref) {
  if (!record(ref) || ref.revoked || !present(ref.id) || !present(ref.source)) return null
  const a = ref.answer
  if (!record(a) || a.revoked || !present(a.source) || !present(a.sourceQuestion) ||
      !present(a.quote) || a.sourceQuestion.trim() === card.question?.trim() ||
      (a.context !== undefined && typeof a.context !== 'string')) return null
  return { id:ref.id, source:ref.source, answer:{ source:a.source, sourceQuestion:a.sourceQuestion,
    quote:a.quote, ...(a.context !== undefined && { context:a.context }) } }
}

// A full parent snapshot binds references by UID. A claim reused across UIDs
// (including a partially specified claim) is ambiguous. Never infer ownership
// from matching names, question text, or the quoted words.
export function referenceAnswers(cards) {
  const owners = new Map(), duplicates = new Set(), seen = new Set(), answers = new Map()
  const claims = ref => [['id', ref?.id], ['source', ref?.source], ['question', ref?.answer?.sourceQuestion]]
    .filter(([,value]) => present(value)).map(([kind,value]) => JSON.stringify([kind,value.trim()]))
  for (const card of cards) {
    if (!present(card?.uid)) continue
    if (seen.has(card.uid)) duplicates.add(card.uid)
    seen.add(card.uid)
    if (!Array.isArray(card.references)) continue
    for (const ref of card.references) for (const key of claims(ref)) {
      if (!owners.has(key)) owners.set(key,new Set())
      owners.get(key).add(card.uid)
    }
  }
  for (const card of cards) {
    if (!present(card?.uid) || card.decision || duplicates.has(card.uid) ||
        !Array.isArray(card.references) || !card.references.length) continue
    const refs = card.references.map(ref => complete(card,ref))
    if (refs.some(ref => !ref)) continue
    const unique = new Map(refs.map(ref => [JSON.stringify(ref),ref]))
    if (unique.size !== 1) continue
    const ref = unique.values().next().value
    if (claims(ref).every(key => owners.get(key)?.size === 1)) answers.set(card.uid,ref)
  }
  return answers
}

export function referenceWait(ref, row) {
  const a = ref.answer
  // Use the known activity time, not an invented timestamp for the older answer.
  return { text:[`Referenced answer (${ref.id})`, `Reference: ${ref.source}`,
    `Original question: ${a.sourceQuestion}`, `Answer: ${a.source}`, 'Quote:', a.quote,
    ...(a.context ? ['Context:', a.context] : [])].join('\n'), at:row.lastActivityAt }
}
