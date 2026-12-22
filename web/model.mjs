export const locales = ["en", "zh-Hans", "zh-Hant"];
// One product-wide setting, English until the owner changes it. Only "system"
// looks at the device.
export function language(setting, preferred = []) {
  if (locales.includes(setting)) return setting;
  if (setting !== "system") return "en";
  for (const tag of preferred) {
    try {
      const loc = new Intl.Locale(tag).maximize();
      if (loc.language === "en") return "en";
      if (loc.language === "zh") return loc.script === "Hant" ? "zh-Hant" : "zh-Hans";
    } catch {}
  }
  return "en";
}
export const list = v => Array.isArray(v) ? v : [];
export const can = (obj, action) => list(obj?.actions).includes(action);
export function fact(value, tr) {
  return value == null ? tr("unknown") : String(value);
}
export const shortSHA = value => typeof value === "string" && value ? value.slice(0,7) : "";
export const verdictAction = (hasOpen, op) => ({
  label: op === "PASS" && hasOpen ? "keepCounters" : op,
  primary: op === (hasOpen ? "FAIL" : "PASS")
});
export const diffAnchor = (path, row) =>
  typeof path === "string" && path && (row.k === "+" || row.k === " ") &&
  Number.isSafeInteger(row.n) && row.n > 0 ? {path, line:row.n} : null;
export const chatShortcut = (e, composing) =>
  e.key === "Enter" && !e.repeat && !e.shiftKey && !e.altKey &&
  Boolean(e.metaKey || e.ctrlKey) && !composing && !e.isComposing && e.keyCode !== 229;
export function cardView(c, tr, locale, seatName = () => "") {
  const code = value => value == null ? "" : tr(value);
  const number = n => typeof n === "number" ? new Intl.NumberFormat(locale).format(n) : "";
  const date = c.at == null ? NaN : Date.parse(c.at);
  const info = [];
  const put = (k, v) => { if (v !== "" && v != null) info.push([tr(k), v]); };
  let body = c.text ?? "", state = "";
  switch (c.type) {
    case "message": state = c.to && c.delivery != null ? code(c.delivery) : ""; break;
    case "rule": put("revision", number(c.rev)); break;
    case "dispatch": state = code(c.stage) || tr("unknown"); body = c.fault == null ? "" : code(c.fault); break;
    case "candidate":
      put("seat", seatName(c.seat)); put("dirty", c.dirty == null ? "" : tr(c.dirty ? "yes" : "no"));
      put("receipt", code(c.receipt?.work)); put("report", c.receipt?.text);
      state = c.verdict === "PASS" ? tr("outcomePass") : c.verdict === "FAIL" ? tr("outcomeFail") : code(c.verdict) || tr("notJudged");
      body = c.note ?? ""; break;
    case "counter": put("location", [c.path, number(c.line)].filter(Boolean).join(":")); // fall through
    case "question": put("status", c.open == null ? "" : tr(c.open ? "unresolved" : "resolved")); break;
  }
  return {title: c.type === "message" ? "" : tr(c.type), by: c.by === "owner" ? tr("you") : seatName(c.by),
    at: Number.isFinite(date) ? new Intl.DateTimeFormat(locale,{dateStyle:"short",timeStyle:"short"}).format(date) : "",
    body, info, state};
}
export function counterReview(cards, candidate) {
  const rows = list(cards).filter(x => x.type === "counter" && x.cand === candidate.cand);
  const map = new Map(rows.map(x => [x.id, x]));
  const complete = Array.isArray(candidate.counters) && rows.every(x => typeof x.id === "string" && typeof x.open === "boolean" && typeof x.text === "string") && map.size === rows.length && candidate.counters.every(id => map.has(id));
  return { rows, complete, seen: rows.filter(x => x.open === true).map(x => x.id) };
}
export const newCounters = (before, now) => {
  const old = new Set(before);
  return now.filter(id => !old.has(id));
};
// Cursor steps only through the displayed slice; even a single giant hunk stays paged.
export function diffPage(file, cursor = [0, -1], limit = 100) {
  if (!Number.isInteger(limit) || limit < 1) throw new RangeError("limit");
  const rows = [], hunks = list(file?.hunks);
  let [h, i] = cursor;
  if (!Number.isInteger(h) || !Number.isInteger(i) || h < 0 || i < -1) throw new RangeError("cursor");
  while (h < hunks.length && rows.length < limit) {
    const chunk = hunks[h], lines = list(chunk.lines);
    if (i === -1) { rows.push({header:chunk.header}); i++; }
    else if (i < lines.length) rows.push(lines[i++]);
    if (i >= lines.length) { h++; i = -1; }
  }
  return {rows, next:h < hunks.length ? [h, i] : null};
}
export function links(online, streamOpen, last) {
  return {status: !online ? "offline" : streamOpen ? "online" : "reconnecting", last};
}
// A trailing read runs after any number of invalidations during the active read.
export function coalescer(read) {
  let dirty = false, running = null;
  return function invalidate() {
    dirty = true;
    if (!running) running = Promise.resolve().then(async () => {
      try { while (dirty) { dirty = false; await read(); } }
      finally { running = null; }
    });
    return running;
  };
}
export function gate(makeId) {
  const entries = new Map();
  return {
    pending: key => entries.get(key),
    async write(key, route, payload, send) {
      const sig = JSON.stringify([route, payload]);
      let e = entries.get(key);
      if (e?.busy) throw Object.assign(new Error("busy"), {code:"busy"});
      if (e && e.sig !== sig) throw Object.assign(new Error("uncertain"), {code:"uncertain"});
      if (!e) {
        e = {sig, route, body:{...payload, id:makeId()}, busy:false};
        entries.set(key, e);
      }
      e.busy = true;
      try {
        const result = await send(e.route, e.body);
        entries.delete(key); return result;
      } catch (err) {
        if (err.definite === true) entries.delete(key);
        throw err;
      } finally { e.busy = false; }
    }
  };
}
