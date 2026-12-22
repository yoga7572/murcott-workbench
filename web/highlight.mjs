// Colours for changed code. A line in, ranges out: [from, to, kind]. The text itself is never touched,
// so a wrong guess can only cost a colour. Rules are sticky and linear; long lines stay plain.
const LONG = 2000, DEEP = 40;
const types = {js: "js mjs cjs jsx ts mts cts tsx", json: "json jsonc webmanifest", css: "css", html: "html htm", python: "py pyi", shell: "sh bash zsh", markdown: "md markdown"};
const byType = new Map(Object.entries(types).flatMap(([lang, ext]) => ext.split(" ").map(e => [e, lang])));
export const languageOf = path => byType.get(/\.([a-z]+)$/i.exec(String(path ?? ""))?.[1].toLowerCase()) ?? null;

const words = s => new Set(s.split(" "));
const JS = words("abstract as asserts async await break case catch class const continue debugger declare default delete do else enum export extends false finally for from function get if implements import in infer instanceof interface is keyof let namespace new null of private protected public readonly return satisfies set static super switch this throw true try type typeof undefined var void while with yield");
const PY = words("False None True and as assert async await break case class continue def del elif else except finally for from global if import in is lambda match nonlocal not or pass raise return try while with yield");
const SH = words("case do done elif else esac exit export fi for function if in local readonly return set shift source then trap unset until while");

// Kinds: c comment, s string, k keyword, n number, f function, t type or tag, p property.
const before = (s, i) => { while (i > 0 && (s[i - 1] === " " || s[i - 1] === "\t")) i--; return s[i - 1] ?? ""; };
const after = (s, i) => { while (s[i] === " " || s[i] === "\t") i++; return s[i] ?? ""; };
function jsWord(w, s, from, to) {
  const b = before(s, from), n = after(s, to);
  if (b === "." && s[from - 2] !== ".") return n === "(" ? "f" : "p";
  if (n === ":" && (b === "" || b === "{" || b === ",")) return "p";
  return JS.has(w) ? "k" : n === "(" ? "f" : /^[A-Z]/.test(w) ? "t" : null;
}
const pyWord = (w, s, from, to) => PY.has(w) && before(s, from) !== "." ? "k" : after(s, to) === "(" ? "f" : /^[A-Z]/.test(w) ? "t" : null;
const shWord = (w, s, from, to) => s[to] === "=" ? "p" : SH.has(w) ? "k" : ["", "|", "&", ";", "("].includes(before(s, from)) ? "f" : null;
// A slash starts an expression only where a value may start.
const regexHere = (s, i) => { const b = before(s, i); return !/[\w$)\]}.<]/.test(b) || /(?:^|[^\w$.])(?:return|typeof|case|of|in|await|yield)\s*$/.test(s.slice(Math.max(0, i - 12), i)); };

const blank = [/\s+/y], string = [/"(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'/y, "s"], number = [/(?:0[xob][\da-f_]+|\d[\d_]*(?:\.[\d_]+)?(?:e[+-]?\d+)?)n?/iy, "n"];
const name = /[A-Za-z_$\u0080-\uffff][\w$\u0080-\uffff]*/y;
const js = [blank, [/\/\/.*/y, "c"], [/\/\*/y, "c", "+block"], string, [/`/y, "s", "+quasi"],
  [/\/(?![*/])(?:[^\\/[]|\\.|\[(?:[^\]\\]|\\.)*\])+\/[a-z]*/y, "s", null, regexHere], [/[@#][\w$]+/y, "p"], [name, jsWord], number];
const tags = [[/<!--/y, "c", "+remark"], [/<![^>]*>/y, "k"], [/<(?:script)(?![\w-])/iy, "t", "+openScript"], [/<(?:style)(?![\w-])/iy, "t", "+openStyle"], [/<\/?[A-Za-z][\w:-]*/y, "t", "+tag"], [/&#?\w+;/y, "n"], [/[^<&]+/y]];
const inTag = end => [blank, [/\/?>/y, "t", end], [/"/y, "s", "+double"], [/'/y, "s", "+single"], [/[^\s=>"'/]+/y, "p"]];
const css = [blank, [/\/\*/y, "c", "+block"], [/@[\w-]+/y, "k"], [/!important/y, "k"], string, [/--[\w-]+/y, "p"],
  [/#[\da-f]{3,8}(?![\w-])/iy, "n", null, (s, i) => s.lastIndexOf(":", i) > s.lastIndexOf("{", i)],
  [/[.#][A-Za-z_-][\w-]*/y, "t"], [/[+-]?(?:\d+(?:\.\d+)?|\.\d+)(?:%|[a-z]+)?/iy, "n"],
  [/[A-Za-z-][\w-]*/y, (w, s, from, to) => s[to] === "(" ? "f" : after(s, to) === ":" && ["", "{", ";"].includes(before(s, from)) && !/^[^;{}]*(?:\{|,\s*$)/.test(s.slice(to)) ? "p" : null]];
const states = {
  js: js, block: [[/\*\//y, "c", "-"], [/[^*]+|\*/y, "c"]],
  quasi: [[/`/y, "s", "-"], [/\$\{/y, "k", "+hole"], [/\\.?/y, "s"], [/[^`\\$]+|\$/y, "s"]],
  hole: [[/\}/y, "k", "-"], [/\{/y, null, "+brace"], ...js], brace: [[/\}/y, null, "-"], [/\{/y, null, "+brace"], ...js],
  json: [blank, [/\/\/.*/y, "c"], [/\/\*/y, "c", "+block"], [/"(?:[^"\\]|\\.)*"/y, (w, s, from, to) => after(s, to) === ":" ? "p" : "s"], [/(?:true|false|null)\b/y, "k"], [/-?\d+(?:\.\d+)?(?:e[+-]?\d+)?/iy, "n"]],
  css, html: tags, remark: [[/-->/y, "c", "-"], [/[^-]+|-/y, "c"]],
  tag: inTag("-"), openScript: inTag("=script"), openStyle: inTag("=style"),
  double: [[/"/y, "s", "-"], [/[^"]+/y, "s"]], single: [[/'/y, "s", "-"], [/[^']+/y, "s"]],
  script: [[/<\/script/iy, "t", "=tag"], ...js], style: [[/<\/style/iy, "t", "=tag"], ...css],
  python: [blank, [/#.*/y, "c"], [/[rbfu]{0,2}"""/iy, "s", "+doc2"], [/[rbfu]{0,2}'''/iy, "s", "+doc1"], [/[rbfu]{0,2}(?:"(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*')/iy, "s"], [/@[\w.]+/y, "f"], [name, pyWord], number],
  doc2: [[/"""/y, "s", "-"], [/\\.?/y, "s"], [/[^"\\]+|"/y, "s"]], doc1: [[/'''/y, "s", "-"], [/\\.?/y, "s"], [/[^'\\]+|'/y, "s"]],
  shell: [blank, [/#.*/y, "c", null, (s, i) => i === 0 || /[\s;(]/.test(s[i - 1])], [/'[^']*'/y, "s"], [/"(?=(?:[^"\\]|\\.)*")/y, "s", "+quoted"], [/\$\{[^}]*\}|\$(?:\w+|[@#?*!$-])/y, "p"], [/\\./y], [/\d+(?![\w.-])/y, "n"], [/-[\w-]*/y], [/[A-Za-z_.\/~][\w.\/~-]*/y, shWord]],
  quoted: [[/"/y, "s", "-"], [/\$\{[^}"]*\}|\$(?:\w+|[@#?*!$-])/y, "p"], [/\\.?/y, "s"], [/[^"\\$]+|\$/y, "s"]],
  markdown: [[/^\s*(?:```|~~~).*/y, "s", "+fence"], [/^#{1,6}\s.*/y, "k"], [/^\s*>.*/y, "c"], [/^\s*(?:[-*+]|\d+[.)])\s/y, "n"], [/`[^`]+`/y, "s"], [/\*\*[^*]+\*\*/y, "t"], [/!?\[[^\]]*\]\([^)]*\)/y, "f"], [/[^`*![]+/y]],
  fence: [[/^\s*(?:```|~~~)\s*$/y, "s", "-"], [/.+/y, "s"]]
};
// One line. `stack` is what is still open from the lines above; it is changed in place.
export function markLine(stack, text) {
  const marks = [];
  if (typeof text !== "string" || text.length > LONG) return marks;
  let at = 0;
  scan: while (at < text.length) {
    for (const [re, kind, move, when] of states[stack.at(-1)]) {
      re.lastIndex = at;
      const m = re.exec(text);
      if (!m || when && !when(text, at)) continue;
      const to = at + m[0].length, k = typeof kind === "function" ? kind(m[0], text, at, to) : kind, last = marks.at(-1);
      if (k) { if (last?.[2] === k && last[1] === at) last[1] = to; else marks.push([at, to, k]); }
      if (move === "-") { if (stack.length > 1) stack.pop(); }
      else if (move?.[0] === "=") stack[stack.length - 1] = move.slice(1);
      else if (move && stack.length < DEEP) stack.push(move.slice(1));
      at = to; continue scan;
    }
    at++;
  }
  return marks;
}
// A hunk may begin inside a comment: its first lone end says so.
function opening(lang, lines, side) {
  const [open, close, state] = lang === "html" ? ["<!--", /^[^"'`]*-->\s*$/, "remark"] : ["/*", /^[^"'`]*\*\/\s*$/, "block"];
  if (!["js", "css", "json", "html"].includes(lang)) return [lang];
  for (const l of lines.slice(0, 200)) {
    if (l.k === side || typeof l.t !== "string") continue;
    if (l.t.includes(open)) break;
    if (close.test(l.t.slice(0, LONG))) return [lang, state];
  }
  return [lang];
}
// The old and the new text are read as two files. Work goes only as far as the reader has paged.
export function marker(file) {
  const lang = languageOf(file.path), hunks = new Map();
  return (h, i) => {
    const lines = file.hunks?.[h]?.lines;
    if (!lang || !Array.isArray(lines)) return [];
    let w = hunks.get(h);
    if (!w) hunks.set(h, w = {done: [], old: opening(lang, lines, "+"), now: opening(lang, lines, "-")});
    while (w.done.length <= i && w.done.length < lines.length) {
      const l = lines[w.done.length];
      if (l.k === "-") w.done.push(markLine(w.old, l.t));
      else { if (l.k !== "+") markLine(w.old, l.t); w.done.push(markLine(w.now, l.t)); }
    }
    return w.done[i] ?? [];
  };
}
