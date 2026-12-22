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
export function cardView(c, tr, locale) {
  const code = value => value == null ? tr("unknown") : tr(value);
  const number = n => typeof n === "number" ? new Intl.NumberFormat(locale).format(n) : tr("unknown");
  const date = Date.parse(c.at);
  const info = [];
  const put = (k, v) => info.push([tr(k), v]);
  let body = c.text ?? null;
  switch (c.type) {
    case "message": put("mode", code(c.mode)); put("to", c.to === null ? tr("nobody") : fact(c.to, tr)); put("delivery", code(c.delivery)); break;
    case "rule": put("revision", number(c.rev)); break;
    case "dispatch": put("seat", fact(c.seat, tr)); put("role", code(c.role)); put("generation", number(c.gen)); put("stage", code(c.stage)); put("fault", code(c.fault)); break;
    case "candidate":
      put("sha", fact(c.cand, tr)); put("base", fact(c.base, tr)); put("seat", fact(c.seat, tr));
      put("files", number(c.files)); put("adds", number(c.adds)); put("dels", number(c.dels));
      put("dirty", c.dirty == null ? tr("unknown") : tr(c.dirty ? "yes" : "no"));
      put("receipt", code(c.receipt?.work)); put("report", fact(c.receipt?.text, tr)); put("verdict", c.verdict === "PASS" ? tr("outcomePass") : c.verdict === "FAIL" ? tr("outcomeFail") : code(c.verdict)); body = c.note; break;
    case "counter": put("location", [fact(c.path, tr), number(c.line)].join(":")); // fall through
    case "question": put("status", c.open == null ? tr("unknown") : tr(c.open ? "unresolved" : "resolved")); break;
  }
  return { title: tr(c.type), by: fact(c.by, tr),
    at: Number.isFinite(date) ? new Intl.DateTimeFormat(locale, {dateStyle:"short", timeStyle:"short"}).format(date) : tr("unknown"),
    body: body == null && (c.type === "dispatch") ? "" : fact(body, tr), info };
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
