// Heuristics, not a promise to identify every secret. No raw secondary index
// or query cache is persisted. Only index the viewer's current filtered view.
const marker = '[已遮蔽]';
const patterns = [
  /-----BEGIN (?:[A-Z0-9 ]* )?PRIVATE KEY-----[\s\S]*?(?:-----END (?:[A-Z0-9 ]* )?PRIVATE KEY-----|$)/g,
  /\bBearer[ \t]+[A-Za-z0-9._~+/=-]+/gi,
  /(?:["']?(?:api[_-]?key|access[_-]?token|authorization|refresh[_-]?token|secret|password|token)["']?\s*[:=]\s*)(?:"[^"\r\n]*"|'[^'\r\n]*'|[^\s,;}\]]+)/gi,
  /\b(?:sk-(?:proj-|ant-)?[A-Za-z0-9_-]{10,}|gh[pousr]_[A-Za-z0-9_]{10,}|github_pat_[A-Za-z0-9_]{12,}|xox[baprs]-[A-Za-z0-9-]{10,}|AKIA[A-Z0-9]{16})\b/g,
  /\beyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\b/g
];
function mask(value) {
  let out = value;
  for(const pattern of patterns) out = out.replace(pattern,marker);
  return out;
}
export const pointerSafe = id => typeof id === 'string' && mask(id) === id;
export function indexed(entry,row,label) {
  const {actor,command:c} = entry;
  let masked = false;
  const safe = v => {
    const x = mask(String(v));
    if(x !== String(v)) masked = true;
    return x;
  };
  const tokens = [actor,label];
  for(const [key,value] of Object.entries(c)) {
    if(key === 'sig' || key === 'publicKey' || value === null) continue;
    if(Array.isArray(value)) tokens.push(...value); else tokens.push(value);
  }
  const terms = tokens.map(safe).map(v=>v.toLowerCase());
  const message = row(entry);
  for(const [k,v] of Object.entries(message))
    if(typeof v === 'string' && k !== 'id') message[k] = safe(v);
  // id is the exact original pointer, not a secret-storage field.
  return {terms, message:{...message,indexMasked:masked}};
}
