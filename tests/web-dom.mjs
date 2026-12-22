// Just enough of a browser to run the real page under node:test. No layout: a test
// sets the width itself. Only what web/ uses is here, and nothing parses markup but
// web/index.html.
import {STUCK} from "./patience.mjs";
import {readFileSync} from "node:fs";

const text = 3, element = 1, dash = k => "data-" + k.replace(/[A-Z]/g, c => "-" + c.toLowerCase());
class Node {
  parentNode = null; childNodes = [];
  get firstChild() { return this.childNodes[0] ?? null; }
  get nextSibling() { return this.parentNode?.childNodes[this.parentNode.childNodes.indexOf(this) + 1] ?? null; }
  get isConnected() { let n = this; while (n.parentNode) n = n.parentNode; return n === document.documentElement; }
  remove() { const p = this.parentNode; if (p) p.childNodes.splice(p.childNodes.indexOf(this), 1); this.parentNode = null; }
  insertBefore(n, before) {
    n.remove(); const at = before ? this.childNodes.indexOf(before) : this.childNodes.length;
    if (at < 0) throw Error("not a child");
    this.childNodes.splice(at, 0, n); n.parentNode = this; return n;
  }
  append(...ns) { for (const n of ns) this.insertBefore(n instanceof Node ? n : new Text(n), null); }
  replaceChildren(...ns) { for (const n of [...this.childNodes]) n.remove(); this.append(...ns); }
  get textContent() { return this.childNodes.map(n => n.textContent).join(""); }
  set textContent(v) { this.replaceChildren(...(String(v) ? [String(v)] : [])); }
}
class Text extends Node {
  nodeType = text; nodeName = "#text";
  constructor(v) { super(); this.nodeValue = String(v); }
  get textContent() { return this.nodeValue; }
}
class Element extends Node {
  nodeType = element; attrs = new Map(); listeners = {}; scrolled = 0; scrollTop = 0; scrollHeight = 0; clientHeight = 0; value = "";
  style = {setProperty() {}};
  constructor(name) {
    super(); this.nodeName = name.toUpperCase(); this.localName = name;
    this.dataset = new Proxy({}, {get: (_, k) => this.attrs.get(dash(k)), set: (_, k, v) => (this.attrs.set(dash(k), String(v)), true),
      deleteProperty: (_, k) => (this.attrs.delete(dash(k)), true), has: (_, k) => this.attrs.has(dash(k))});
    const names = () => this.className.split(/\s+/).filter(Boolean), put = a => { this.className = [...new Set(a)].join(" "); };
    this.classList = {contains: c => names().includes(c), add: c => put([...names(), c]), remove: c => put(names().filter(x => x !== c)),
      toggle: (c, on = !names().includes(c)) => on ? put([...names(), c]) : put(names().filter(x => x !== c))};
  }
  getAttribute(k) { return this.attrs.get(k) ?? null; }
  setAttribute(k, v) { this.attrs.set(k, String(v)); }
  removeAttribute(k) { this.attrs.delete(k); }
  hasAttribute(k) { return this.attrs.has(k); }
  getAttributeNames() { return [...this.attrs.keys()]; }
  get options() { return this.querySelectorAll("option"); }
  get clientWidth() { return innerWidth; }
  addEventListener(k, f) { (this.listeners[k] ??= []).push(f); }
  focus() { document.activeElement = this; }
  blur() { document.activeElement = document.body; }
  scrollIntoView() { this.scrolled++; }
  showModal() { this.setAttribute("open", ""); }
  close() { this.removeAttribute("open"); }
  matches(sel) {
    const m = /^([a-z][a-z0-9]*)?(#[\w-]+)?((?:\.[\w-]+)*)(?:\[([\w-]+)(?:="(.*)")?\])?$/.exec(sel);
    if (!m) throw Error("selector " + sel);
    const [, tag, id, cls, attr, value] = m;
    return (!tag || tag === this.localName) && (!id || this.id === id.slice(1)) && cls.split(".").filter(Boolean).every(c => this.classList.contains(c)) &&
      (!attr || this.hasAttribute(attr) && (value === undefined || this.getAttribute(attr) === value));
  }
  querySelectorAll(sel) {
    if (sel.includes(",")) return sel.split(",").flatMap(s => this.querySelectorAll(s.trim()));
    const [first, ...rest] = sel.split(" "), all = [];
    (function walk(n) { for (const c of n.childNodes) if (c.nodeType === element) { all.push(c); walk(c); } })(this);
    const hit = all.filter(n => n.matches(first));
    return rest.length ? hit.flatMap(n => n.querySelectorAll(rest.join(" "))) : hit;
  }
  querySelector(sel) { return this.querySelectorAll(sel)[0] ?? null; }
}
for (const [k, a = k] of [["id"], ["title"], ["type"], ["src"], ["href"], ["role"], ["lang"], ["className", "class"]])
  Object.defineProperty(Element.prototype, k, {get() { return this.getAttribute(a) ?? ""; }, set(v) { this.setAttribute(a, v); }});
for (const k of ["disabled", "hidden"])
  Object.defineProperty(Element.prototype, k, {get() { return this.hasAttribute(k); }, set(v) { v ? this.setAttribute(k, "") : this.removeAttribute(k); }});

let innerWidth = 1440;
const root = new Element("html"), body = new Element("body");
function parse(html) {
  const empty = new Set(["meta", "link", "input"]); let at = body;
  for (const [, close, name, attrs] of html.slice(html.indexOf(">", html.indexOf("<body")) + 1, html.indexOf("</body>")).matchAll(/<(\/?)([a-z0-9]+)([^>]*)>/g)) {
    if (close) { at = at.parentNode; continue; }
    const n = new Element(name);
    for (const [, k, v = ""] of attrs.matchAll(/([\w-]+)(?:="([^"]*)")?/g)) n.setAttribute(k, v);
    at.append(n); if (!empty.has(name)) at = n;
  }
  if (at !== body) throw Error("index.html is not closed");
}
const listen = () => {}, queries = [];
// `answer(path)` is the host: it returns JSON, or undefined for 404.
export async function openPage(answer, width = 1440) {
  innerWidth = width; root.append(new Element("head"), body);
  const theme = new Element("meta"); theme.id = "themeColor"; root.childNodes[0].append(theme);
  parse(readFileSync(new URL("../web/index.html", import.meta.url), "utf8"));
  const later = globalThis.setTimeout, stored = new Map();
  const define = (k, value) => Object.defineProperty(globalThis, k, {value, configurable: true, writable: true});
  define("document", {documentElement: root, body, activeElement: body, hidden: false, title: "", addEventListener: listen,
    createElement: n => new Element(n), createElementNS: (_, n) => new Element(n), createTextNode: v => new Text(v), getSelection: () => "",
    getElementById: id => root.querySelector("#" + id), querySelector: s => root.querySelector(s), querySelectorAll: s => root.querySelectorAll(s)});
  define("window", {addEventListener: listen});
  define("navigator", {onLine: true, language: "en", languages: ["en"], userAgent: "Macintosh", platform: "MacIntel"});
  define("matchMedia", q => { const max = /max-width:(\d+)px/.exec(q)?.[1]; const m = {get matches() { return max ? innerWidth <= Number(max) : false; }, addEventListener: (_, f) => queries.push(f)}; return m; });
  define("localStorage", {getItem: k => stored.get(k) ?? null, setItem: (k, v) => stored.set(k, v)});
  define("history", {pushState: listen, replaceState: listen, back: listen, forward: listen});
  define("location", {hash: "", pathname: "/", search: ""});
  define("Element", Element); define("CSS", {escape: v => v});
  define("ResizeObserver", class { observe() {} });
  define("EventSource", class { static CLOSED = 2; close() {} });
  // The page's own clocks must not keep the test process alive.
  define("setInterval", () => 0); define("setTimeout", (...a) => { const t = later(...a); t.unref(); return t; });
  let written = null;
  define("fetch", async (url, o) => {
    if (o?.method === "POST" && written) { const r = await written(String(url), JSON.parse(o.body)); return {ok: r.status < 300, status: r.status, json: async () => r.body}; }
    const v = answer(String(url)), s = JSON.stringify(v ?? {}); return {ok: v !== undefined, status: v === undefined ? 404 : 200, json: async () => JSON.parse(s), text: async () => s}; });
  let reply; define("self", {postMessage: data => reply({data: structuredClone(data)})});
  await import("../web/diff-worker.mjs");
  define("Worker", class { constructor() { reply = m => this.onmessage(m); } postMessage(m) { queueMicrotask(() => self.onmessage({data: structuredClone(m)})); } terminate() {} });
  await import("../web/app.js");
  const settle = async (ok, why = String(ok)) => { for (const end = performance.now() + STUCK;;) { if (ok()) return; if (performance.now() > end) throw Error("not reached: " + why); await new Promise(r => later(r, 5)); } };
  // Hidden is what the page hides itself, by attribute or by leaving it out.
  const shown = n => { for (; n && n !== root; n = n.parentNode) if (n.hidden) return false; return true; };
  const find = k => root.querySelectorAll("[data-key]").filter(n => n.dataset.key === k);
  return {root, settle, post(f) { written = f; }, shown, find, resize(w) { innerWidth = w; for (const f of queries) f(); },
    async click(n) { if (!n || n.disabled) throw Error("nothing to click"); n.onclick?.({currentTarget: n, preventDefault() {}, stopPropagation() {}}); await new Promise(r => later(r, 20)); },
    mains: () => root.querySelectorAll(".btn.go").filter(n => shown(n) && !n.disabled && !root.querySelector("#editor").querySelectorAll(".btn").includes(n))};
}
