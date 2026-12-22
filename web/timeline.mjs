import {list} from "./model.mjs";

// The conversation of a task: ledger cards and what the agents said and did, in one order.
const KINDS = {
  read: ["read", "notebookread", "view", "view_image", "read_file"],
  look: ["grep", "glob", "ls", "search", "toolsearch", "list_dir"],
  edit: ["edit", "write", "multiedit", "notebookedit", "apply_patch", "write_file"],
  run: ["bash", "shell", "exec", "exec_command", "local_shell", "shell_command", "write_stdin", "bashoutput"],
  web: ["webfetch", "websearch", "web_search", "web_search_call"]
};
const kindOf = new Map(Object.entries(KINDS).flatMap(([k, names]) => names.map(n => [n, k])));
export const toolKind = name => kindOf.get(String(name ?? "").toLowerCase()) ?? "other";
// Reading one file five times is one file; five commands are five commands.
export function toolCounts(items) {
  const seen = new Map();
  for (const x of items) {
    const k = toolKind(x.name), set = seen.get(k) ?? new Set();
    set.add(["read", "edit"].includes(k) ? x.title ?? x.id : x.id); seen.set(k, set);
  }
  return [...seen].map(([kind, set]) => ({kind, n: set.size}));
}
const PACKET = /^Task packet: "/;
const time = v => { const t = v == null ? NaN : Date.parse(v); return Number.isFinite(t) ? t : null; };
// Something without a time stays where its own source put it.
function placed(rows, order) {
  let last = -Infinity;
  return rows.map((row, i) => { last = Math.max(last, time(row.at) ?? last); return {row, t: last, order, i}; });
}
export function timeline(cards, acts = []) {
  const said = list(cards).filter(c => c.type === "message" && c.by === "owner" && c.to && c.mode !== "aside" && typeof c.text === "string").map(c => c.text.trim());
  const flows = [placed(list(cards).map(c => ({at: c.at, card: c})), 0)];
  acts.forEach((act, n) => flows.push(placed(list(act.items).filter(x => {
    if (x.kind !== "text" || x.by !== "owner") return true;
    const at = said.indexOf(String(x.text ?? "").trim()); // the same words are already a message card
    if (at < 0) return true;
    said.splice(at, 1); return false;
  }).map(x => ({at: x.at, item: x, act})), n + 1)));
  const all = flows.flat().sort((a, b) => a.t === b.t ? a.order - b.order || a.i - b.i : a.t < b.t ? -1 : 1);
  const rows = [], heads = new Map();
  let head = null, speaker = null, tools = null;
  const cut = () => { speaker = head = tools = null; };
  for (const {row, t} of all) {
    if (row.card) {
      const c = row.card; tools = null;
      if (!head || c.by !== head.seat) cut();
      if (c.type === "message" && c.by !== "owner") {
        if (!head) { head = {type: "head", id: "h-" + c.id, seat: c.by, from: t, to: t, live: false}; rows.push(head); speaker = null; }
        rows.push({type: "text", id: c.id, ref: c.id, text: c.text, at: c.at}); continue;
      }
      rows.push({type: c.type === "message" ? "owner" : "card", id: c.id, card: c}); continue;
    }
    const {item: x, act} = row;
    if (x.kind === "text" && x.by === "owner") {
      cut();
      rows.push(PACKET.test(x.text ?? "") ? {type: "packet", id: x.id, text: x.text, at: x.at} :
        {type: "owner", id: x.id, card: {id: x.id, type: "message", by: "owner", at: x.at, text: x.text}});
      continue;
    }
    if (speaker !== act.dispatch) {
      head = {type: "head", id: "h-" + act.dispatch + "-" + x.id, seat: act.seat, from: t, to: t, live: false};
      rows.push(head); speaker = act.dispatch; tools = null;
    }
    head.to = Math.max(head.to, t); heads.set(act.dispatch, head);
    if (x.kind === "tool") {
      if (!tools || x.status === "running") rows.push(tools = {type: "tools", id: "t-" + x.id, items: []});
      tools.items.push(x);
      if (x.status === "running") tools = null;
    } else { tools = null; rows.push({type: "text", id: x.id, text: x.text ?? "", at: x.at}); }
  }
  for (const act of acts) if (act.state === "working" && heads.has(act.dispatch)) heads.get(act.dispatch).live = true;
  return rows;
}
// Later items replace earlier ones with the same id and keep their place.
export function mergeItems(items, more) {
  const map = new Map(items.map(x => [x.id, x]));
  for (const x of list(more)) if (x && typeof x.id === "string") map.set(x.id, x);
  return [...map.values()];
}
export function elapsed(ms) {
  const s = Math.max(0, Math.floor(ms / 1000)), m = Math.floor(s / 60), h = Math.floor(m / 60), d = Math.floor(h / 24);
  return d ? d + "d" : h ? h + "h" + (h < 10 && m % 60 ? " " + m % 60 + "m" : "") : m ? m + "m" + (m < 10 && s % 60 ? " " + s % 60 + "s" : "") : s + "s";
}
// "" means now. A clock that runs ahead is also now.
export function age(at, now) {
  const t = time(at); if (t === null) return null;
  const m = Math.floor((now - t) / 60000), h = Math.floor(m / 60), d = Math.floor(h / 24);
  return m < 1 ? "" : m < 60 ? m + "m" : h < 24 ? h + "h" : d + "d";
}
export const firstLine = (text, max = 60) => (String(text ?? "").split("\n").find(l => l.trim()) ?? "").trim().slice(0, max);
