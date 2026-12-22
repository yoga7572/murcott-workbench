// Pieces that every part of the page uses.
import {S, taskBusy, lang, tr, list, seat, seatName, key} from "./state.mjs";
import {el, join} from "./dom.mjs";
import {icon, svg} from "./icons.mjs";
import {blocks} from "./markdown.mjs";

export {el, join, icon};
export const box = (tag, cls, ...nodes) => join(el(tag, null, cls), ...nodes);
export const hint = (s, k) => el("p", s, "muted", k);
export const named = (n, label) => { n.setAttribute("aria-label", label); n.title = label; return n; };
// One button: an icon, a label, or an icon whose label is only spoken.
export function btn(k, label, click, {i, cls = "", quiet = false, on, off = false} = {}) {
  const b = el("button", null, "btn " + cls, k);
  b.type = "button"; b.onclick = click;
  if (i) b.append(icon(i));
  if (quiet) named(b, label); else b.append(el("span", label));
  if (on !== undefined) b.setAttribute("aria-pressed", String(on));
  b.disabled = off;
  return b;
}
// A button around arbitrary content, for rows.
export function rowBtn(k, cls, click, current, ...nodes) {
  const b = join(el("button", null, cls, k), ...nodes);
  b.type = "button"; b.onclick = click;
  if (current) b.setAttribute("aria-current", "true");
  return b;
}

// One line that opens when there is more to read.
export const fold = (k, cls, head, body) => {
  const n = body ? box("details", "row " + cls, box("summary", "", ...head, icon("right", "turn")), body) : box("div", "row " + cls, ...head);
  n.dataset.key = k; return n;
};

// Murcott's own faces: one fruit per seat, by its place in the list.
const FACES = [
  [["path", {d: "M16 7.5c.6-3.4 3.6-4.6 6.6-4-.6 3-3.4 5-6.6 4Z", class: "leaf"}], ["ellipse", {cx: 16, cy: 18.5, rx: 11, ry: 10, class: "body"}]],
  [["path", {d: "M15 7c-2.6-2.8-5.8-2.4-7.6-.6 2 2.2 5.2 2.8 7.6.6Z", class: "leaf"}], ["path", {d: "M16 6.5c3.4 0 4.4 3 5.4 5.4 1.2 2.6 4.3 4.3 4.3 8.3 0 5-4.4 8.3-9.7 8.3s-9.7-3.3-9.7-8.3c0-4 3.1-5.7 4.3-8.3 1-2.4 2-5.4 5.4-5.4Z", class: "body"}]],
  [["circle", {cx: 16, cy: 18, r: 10.5, class: "body"}], ["path", {d: "m11 8.5 2.2 1.6L16 7.5l2.8 2.6L21 8.5l-1.2 4h-7.6Z", class: "leaf"}]],
  [["path", {d: "M16 7c1-3.2 3.6-4 6-3.4-.4 2.8-3 4.4-6 3.4Z", class: "leaf"}], ["path", {d: "M16 8.2c2-1.2 10.5-1.7 10.5 7.8S20 28.5 16 27.5c-4 1-10.5-2-10.5-11.5S14 7 16 8.2Z", class: "body"}]],
  [["path", {d: "M5 18.5c1.5-7 6-10 11-10s9.5 3 11 10c-1.5 7-6 10-11 10s-9.5-3-11-10Z", class: "body"}], ["path", {d: "M16 8.5c-.4-2.5 1-4.5 3.5-5", class: "stem"}]],
  [["path", {d: "M10 8c1.5-2.5 4-3 6-1.5C18 5 20.5 5.5 22 8l-6 2.5Z", class: "leaf"}], ["path", {d: "M16 28.5C10 26 6 20 6.5 14c.3-4 5-6 9.5-6s9.2 2 9.5 6c.5 6-3.5 12-9.5 14.5Z", class: "body"}]]
];
const LOOKS = [
  [["circle", {cx: 12.2, cy: 18, r: 1.4, class: "ink"}], ["circle", {cx: 19.8, cy: 18, r: 1.4, class: "ink"}], ["path", {d: "M14 21.2c1.2 1 2.8 1 4 0", class: "line"}]],
  [["path", {d: "M10.8 18.3c.6-1 2-1 2.6 0M18.6 18.3c.6-1 2-1 2.6 0", class: "line"}], ["circle", {cx: 16, cy: 21.5, r: 1, class: "ink"}]],
  [["circle", {cx: 12.5, cy: 18, r: 1.4, class: "ink"}], ["circle", {cx: 19.5, cy: 18, r: 1.4, class: "ink"}], ["path", {d: "M14.5 21.6h3", class: "line"}]]
];
export function avatar(id, cls = "") {
  const at = Math.max(0, list(S.state?.seats).findIndex(s => s.id === id)), n = at % FACES.length;
  return svg("0 0 32 32", [["rect", {width: 32, height: 32, rx: 8, class: "ground"}], ...FACES[n], ...LOOKS[at % LOOKS.length]],
    "avatar face" + n + " " + cls);
}
export const name = id => el("strong", seatName(id) || tr("someAgent"));
export const stageMark = t => {
  const stage = t.stage, needs = t.needsMe;
  const [i, cls] = {todo: ["todo", "faint"], working: ["", "work"], deciding: ["decide", "needs"], returned: ["returned", "needs"], accepted: ["done", "good"]}[stage] ?? ["pending", "faint"];
  if (i) return icon(i, cls);
  return taskBusy(t) ? spin() : icon(needs ? "alert" : "pending", needs ? "needs" : "work");
};
export const spin = (cls = "") => svg("0 0 24 24", [["circle", {cx: 12, cy: 12, r: 8.5, class: "track"}], ["path", {d: "M12 3.5a8.5 8.5 0 0 1 8.5 8.5"}]], "icon spin work " + cls);
export const said = (n, text) => join(n, el("span", text, "sr-only"));
export const stats = c => c.adds == null && c.dels == null ? null :
  box("span", "stats", c.adds == null ? null : el("span", "+" + c.adds, "add"), c.dels == null ? null : el("span", "−" + c.dels, "del"));
// The end of a path matters most, so the directory gives way first.
export function pathName(path) {
  const cut = String(path ?? "").lastIndexOf("/") + 1, n = box("span", "path", el("span", path.slice(cut), "base"), cut ? el("span", path.slice(0, cut - 1), "dir") : null);
  n.title = path;
  return n;
}
export async function copyText(value, b, field) {
  const label = b.querySelector("span");
  try { await navigator.clipboard.writeText(value); label ? label.textContent = tr("copied") : named(b, tr("copied")); b.classList.add("ok"); }
  catch {
    const sel = getSelection(), r = document.createRange();
    if (field && sel) { r.selectNodeContents(field); sel.removeAllRanges(); sel.addRange(r); }
    label ? label.textContent = tr("copyManual") : named(b, tr("copyManual"));
  }
}

// --- text an agent wrote
const parsed = new Map();
function read(text) {
  if (!parsed.has(text)) { if (parsed.size > 600) parsed.delete(parsed.keys().next().value); parsed.set(text, blocks(text)); }
  return parsed.get(text);
}
function word(n) {
  if (n.t === "text") return document.createTextNode(n.v);
  if (n.t === "code") return el("code", n.v);
  const x = el({strong: "strong", em: "em", del: "del", link: "a"}[n.t]);
  if (n.t === "link") { x.href = n.href; x.target = "_blank"; x.rel = "noopener noreferrer"; x.title = n.href; }
  return join(x, n.kids.map(word));
}
function part(b) {
  switch (b.t) {
    case "head": return join(el("p", null, "h h" + b.level), b.kids.map(word));
    case "rule": return el("hr");
    case "quote": return join(el("blockquote"), b.kids.map(part));
    case "pre": {
      const code = el("code", b.v), pre = box("pre", "", code); pre.tabIndex = 0;
      return box("div", "code", box("div", "code-top", el("span", b.lang), btn(null, tr("copy"), ev => copyText(b.v, ev.currentTarget, code), {i: "copy", quiet: true})), pre);
    }
    case "list": {
      const n = el(b.ordered ? "ol" : "ul");
      if (b.ordered && b.start !== 1) n.setAttribute("start", String(b.start));
      return join(n, b.items.map(x => join(el("li", null, x.done === null ? "" : "task"),
        x.done === null ? null : icon(x.done ? "done" : "todo", x.done ? "good" : "faint"), x.kids.map(part))));
    }
    case "table": {
      const row = (tag, cells) => join(el("tr"), cells.map(c => join(el(tag), c.map(word))));
      const wrap = box("div", "scroll", join(el("table"), join(el("thead"), row("th", b.head)), join(el("tbody"), b.rows.map(r => row("td", r)))));
      wrap.tabIndex = 0; return wrap;
    }
    default: return join(el("p"), b.kids.map(word));
  }
}
export function prose(text, cls = "") {
  const n = join(el("div", null, "prose " + cls), read(String(text ?? "")).map(part));
  n.source = lang.now + text;
  return n;
}
export {key, seat};
