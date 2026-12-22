// A small Markdown reader for text an agent wrote. It yields plain data; dom.mjs
// turns that into nodes, so no HTML in the text can ever become markup.
const FENCE = /^ {0,3}(`{3,}|~{3,})\s*([^\s`]*)[^`]*$/;
const ITEM = /^(\s*)([-*+]|\d{1,9}[.)])\s+(.*)$/;
const HEAD = /^ {0,3}(#{1,6})\s+(.*?)\s*#*\s*$/;
const RULE = /^ {0,3}([-*_])(?:\s*\1){2,}\s*$/;
const CELLS = /^\s*\|?\s*:?-+:?\s*(\|\s*:?-+:?\s*)*\|?\s*$/;
const DEPTH = 6;

export function safeLink(url) {
  try {
    const u = new URL(url);
    return ["http:", "https:"].includes(u.protocol) && !u.username && !u.password ? u.href : null;
  } catch { return null; }
}
export function inline(text, depth = 0) {
  const out = [];
  let plain = "", i = 0;
  const flush = () => { if (plain) out.push({t: "text", v: plain}); plain = ""; };
  const push = n => { flush(); out.push(n); };
  while (i < text.length) {
    const c = text[i];
    if (c === "\\" && /[\\`*_[\]()#~|>-]/.test(text[i + 1] ?? "")) { plain += text[i + 1]; i += 2; continue; }
    if (c === "`") {
      const mark = /^`+/.exec(text.slice(i, i + 32))[0];
      let end = text.indexOf(mark, i + mark.length);
      while (end > 0 && text[end + mark.length] === "`") end = text.indexOf(mark, end + mark.length + 1);
      if (end > 0) { push({t: "code", v: text.slice(i + mark.length, end).replace(/^ (.+) $/, "$1")}); i = end + mark.length; continue; }
      plain += mark; i += mark.length; continue;
    }
    if (depth < DEPTH && (c === "[" || c === "!" && text[i + 1] === "[")) {
      const at = c === "!" ? i + 1 : i;
      const m = /^\[([^\][]{0,500})\]\(\s*<?([^\s()<>]{1,2000})>?(?:\s+"[^"]{0,300}")?\s*\)/.exec(text.slice(at, at + 3000));
      if (m) {
        const href = safeLink(m[2]), kids = inline(m[1] || m[2], depth + 1);
        // An image is only a link: nothing outside this page is ever loaded.
        if (href) push({t: "link", href, kids});
        else { flush(); out.push(...kids); }
        i = at + m[0].length; continue;
      }
    }
    if (depth < DEPTH && (c === "*" || c === "_" || c === "~")) {
      const two = text[i + 1] === c, mark = two ? c + c : c;
      const word = c === "_" && /[\p{L}\p{N}]/u.test(text[i - 1] ?? "");
      if ((c !== "~" || two) && !word && /\S/.test(text[i + mark.length] ?? "")) {
        let end = text.indexOf(mark, i + mark.length);
        while (end > 0 && (/\s/.test(text[end - 1]) || !two && text[end + 1] === c)) end = text.indexOf(mark, end + (text[end + 1] === c ? 2 : 1));
        if (end > i + mark.length && !(c === "_" && /[\p{L}\p{N}]/u.test(text[end + mark.length] ?? ""))) {
          push({t: c === "~" ? "del" : two ? "strong" : "em", kids: inline(text.slice(i + mark.length, end), depth + 1)});
          i = end + mark.length; continue;
        }
      }
      plain += mark; i += mark.length; continue;
    }
    if (c === "h" && !/[\p{L}\p{N}]/u.test(text[i - 1] ?? "")) {
      const m = /^https?:\/\/[^\s<>"'`，。；：、）」』】]+/.exec(text.slice(i, i + 2000));
      const raw = m?.[0].replace(/[.,;:!?)\]*_]+$/, ""), href = raw && safeLink(raw);
      if (href) { push({t: "link", href, kids: [{t: "text", v: raw}]}); i += raw.length; continue; }
    }
    plain += c; i++;
  }
  flush();
  return out;
}
const cells = line => line.trim().replace(/^\|/, "").replace(/\|$/, "").split(/(?<!\\)\|/).map(x => inline(x.trim()));
export function blocks(source, depth = 0) {
  const lines = String(source ?? "").replace(/\r\n?/g, "\n").split("\n"), out = [];
  let i = 0;
  while (i < lines.length) {
    const line = lines[i];
    if (!line.trim()) { i++; continue; }
    let m;
    if ((m = FENCE.exec(line))) {
      const close = new RegExp("^ {0,3}" + m[1][0] + "{" + m[1].length + ",}\\s*$"), body = [];
      for (i++; i < lines.length && !close.test(lines[i]); i++) body.push(lines[i]);
      i++; out.push({t: "pre", lang: m[2], v: body.join("\n")}); continue;
    }
    if ((m = HEAD.exec(line))) { out.push({t: "head", level: m[1].length, kids: inline(m[2])}); i++; continue; }
    if (RULE.test(line)) { out.push({t: "rule"}); i++; continue; }
    if (/^ {0,3}>/.test(line)) {
      const body = [];
      for (; i < lines.length && /^ {0,3}>/.test(lines[i]); i++) body.push(lines[i].replace(/^ {0,3}> ?/, ""));
      out.push(depth < DEPTH ? {t: "quote", kids: blocks(body.join("\n"), depth + 1)} : {t: "para", kids: inline(body.join("\n"))});
      continue;
    }
    if ((m = ITEM.exec(line))) {
      const indent = m[1].length, ordered = /\d/.test(m[2]), items = [];
      const start = ordered ? parseInt(m[2], 10) : null;
      while (i < lines.length) {
        const n = ITEM.exec(lines[i]);
        if (!n || n[1].length > indent + 1 || n[1].length < indent || /\d/.test(n[2]) !== ordered) break;
        const body = [n[3]];
        for (i++; i < lines.length; i++) {
          const next = lines[i];
          if (!next.trim()) {
            if (/^\s+\S/.test(lines[i + 1] ?? "") && /^\s*/.exec(lines[i + 1])[0].length > indent + 1) { body.push(""); continue; }
            break;
          }
          const lead = /^\s*/.exec(next)[0].length;
          if (lead <= indent + 1 && (ITEM.test(next) || HEAD.test(next) || FENCE.test(next) || lead <= indent && /^\s*>/.test(next))) break;
          body.push(next.slice(Math.min(lead, indent + n[2].length + 1)));
        }
        const task = /^\[([ xX])\]\s+(.*)$/.exec(body[0]);
        if (task) body[0] = task[2];
        items.push({done: task ? task[1] !== " " : null,
          kids: depth < DEPTH ? blocks(body.join("\n"), depth + 1) : [{t: "para", kids: inline(body.join("\n"))}]});
        let skip = i; while (skip < lines.length && !lines[skip].trim()) skip++;
        const again = ITEM.exec(lines[skip] ?? "");
        if (again && again[1].length >= indent && again[1].length <= indent + 1) i = skip; else break;
      }
      out.push({t: "list", ordered, start, items}); continue;
    }
    if (line.includes("|") && CELLS.test(lines[i + 1] ?? "") && lines[i + 1].includes("-")) {
      const head = cells(line), rows = [];
      for (i += 2; i < lines.length && lines[i].trim() && lines[i].includes("|"); i++) rows.push(cells(lines[i]).slice(0, head.length));
      out.push({t: "table", head, rows}); continue;
    }
    const body = [line.trim()];
    for (i++; i < lines.length && lines[i].trim() && !FENCE.test(lines[i]) && !HEAD.test(lines[i]) && !ITEM.test(lines[i]) &&
      !RULE.test(lines[i]) && !/^ {0,3}>/.test(lines[i]); i++) body.push(lines[i].trim());
    out.push({t: "para", kids: inline(body.join("\n"))});
  }
  return out;
}
// One line for a list row: the first words, without the marks.
export function gist(source, max = 160) {
  const words = n => n.v ?? (n.kids ?? n.items ?? n.head ?? []).map(x => Array.isArray(x) ? x.map(words).join("") : words(x)).join(n.items ? " " : "");
  for (const b of blocks(String(source ?? "").slice(0, 2000))) {
    const s = words(b).replace(/\s+/g, " ").trim();
    if (s) return s.length > max ? s.slice(0, max - 1) + "…" : s;
  }
  return "";
}
