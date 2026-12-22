// The one set of credential shapes, used by the ledger's search projection and by
// the source index. Heuristics, not a promise to identify every secret. No raw
// secondary index or query cache is persisted here.
export const MASK = '[redacted]';
const names = 'key|token|secret|passw(?:or)?d|passphrase|pwd|cookie|authorization';
const cjk = '密码|密碼|口令|密钥|密鑰|金钥|金鑰|令牌|权杖|權杖';
export const secretField = name => new RegExp(names+'|'+cjk+'|^sig$','i').test(name);
// Runs are bounded: on a long unbroken word an open-ended one is quadratic.
const word = String.raw`[\w.-]{0,64}`;
// JSON pasted into JSON escapes its quotes once per level, hence the \\ run.
const quote = String.raw`(?:\\{0,8}["'])?`;
const quoted = String.raw`(?:(?<esc>\\{1,8})(?<q>["'])[\s\S]*?(?:(?<!\\)\k<esc>\k<q>|$)|"(?:\\[\s\S]|[^"\\])*(?:"|$)|'[^']*(?:'|$))`;
const re = (source,flags='gi') => new RegExp(source,flags);
const patterns = [
  /-----BEGIN (?:[A-Z0-9 ]* )?PRIVATE KEY-----[\s\S]*?(?:-----END (?:[A-Z0-9 ]* )?PRIVATE KEY-----|$)/gi,
  // Headers whose whole value is a credential.
  re(String.raw`${quote}(?:(?:proxy-)?authorization|(?:set-)?cookie)${quote}[ \t]*[:=：][ \t]*(?:${quoted}|[^\r\n]*)`),
  /\b(?:Bearer|Basic)[ \t]+[A-Za-z0-9._~+/=-]+/gi,
  // user:password@ in a URL.
  /(?<=:\/\/)[^\s/:@"'<>]*:[^\s/"'<>]*@/g,
  re(String.raw`${quote}${word}(?:${names})${word}${quote}\s*[:=]\s*(?:${quoted}|[^\s,;}\]]+)`),
  // Prose uses these labels too ("密码：必须脱敏"), so require an ASCII value.
  re(String.raw`(?:${word}(?:${names})|${cjk})${quote}\s*[:=：＝]\s*[“「『]?[!-~]{4,}`),
  re(String.raw`--[\w-]{0,64}(?:token|secret|passw(?:or)?d|passphrase|pwd|(?:api|access|secret|private|auth)-?key)[ \t]+(?:${quoted}|[^\s-]\S*)`),
  /\b(?:sk-(?:proj-|ant-)?[A-Za-z0-9_-]{10,}|[rs]k_(?:live|test)_[A-Za-z0-9]{10,}|gh[pousr]_[A-Za-z0-9_]{10,}|github_pat_[A-Za-z0-9_]{12,}|glpat-[A-Za-z0-9_-]{10,}|xox[baprs]-[A-Za-z0-9-]{10,}|AKIA[A-Z0-9]{16}|AIza[A-Za-z0-9_-]{35})\b/g,
  /\beyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\b/g
];
// Keep the line count, so a masked file still lines up with its original.
const blank = x => x.split('\n').map(() => MASK).join('\n');
export const mask = value => patterns.reduce((out,pattern) => out.replace(pattern,blank),value);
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
