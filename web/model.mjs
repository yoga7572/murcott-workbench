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
export const shortSHA = value => typeof value === "string" && value ? value.slice(0,7) : "";
// Open counterexamples or a failed check of the host's make Return the main button.
export const verdictAction = (hasOpen, op, failed = false) => ({
  label: op === "PASS" && hasOpen ? "keepCounters" : op,
  primary: op === (hasOpen || failed ? "FAIL" : "PASS")
});
export const checkCounts = results => ({total: list(results).length, failed: list(results).filter(r => r.exit !== 0 || r.timeout).length});
export const diffAnchor = (path, row) =>
  typeof path === "string" && path && (row.k === "+" || row.k === " ") &&
  Number.isSafeInteger(row.n) && row.n > 0 ? {path, line:row.n} : null;
export const chatShortcut = (e, composing) =>
  e.key === "Enter" && !e.repeat && !e.shiftKey && !e.altKey &&
  Boolean(e.metaKey || e.ctrlKey) && !composing && !e.isComposing && e.keyCode !== 229;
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
// The least the conversation and the panel need to stay usable; between those, the reader's choice.
export const ROOM = {chat: 360, side: 340, most: 720};
export const sideWidth = (wanted, room) => Math.round(Math.max(ROOM.side, Math.min(ROOM.most, room - ROOM.chat, wanted)));
// The pages to step through until `hit(h, i)`, where i is -1 on the line that heads a hunk.
function pagesTo(file, hit, limit) {
  const hunks = list(file?.hunks), stack = [[0, -1]];
  let row = 0;
  for (let h = 0; h < hunks.length; h++) {
    const lines = list(hunks[h].lines);
    for (let i = -1; i < lines.length; i++) {
      if (row && row % limit === 0) stack.push([h, i]);
      row++;
      if (hit(h, i)) return {h, cursors: stack};
    }
  }
  return null;
}
// Where a note on a new-side line is shown: its file, its hunk, and the pages before it.
export function placeNote(files, note, limit = 100) {
  const index = files.findIndex(f => f.path === note.path);
  if (index < 0) return {index: null, cursors: null};
  const at = pagesTo(files[index], (h, i) => { const x = i >= 0 && files[index].hunks[h].lines[i]; return x && x.k !== "-" && x.n === note.line; }, limit);
  return {index, cursors: at?.cursors ?? null, ...(at ? {h: at.h} : {})};
}
// Every place that changed, over all files, in order: one for each hunk.
export const spotsOf = files => files.flatMap((file, f) => list(file.hunks).map((hunk, h) => {
  let adds = 0, dels = 0, from = null, to = null, old = null, last = null;
  for (const r of list(hunk.lines)) {
    if (r.k === "+") adds++; else if (r.k === "-") dels++;
    if (r.n != null) { from ??= r.n; to = r.n; }
    if (r.o != null) { old ??= r.o; last = r.o; }
  }
  return {f, h, from: from ?? old, to: to ?? last, adds, dels};
}));
export const placeSpot = (files, spot, limit = 100) => pagesTo(files[spot.f], h => h === spot.h, limit)?.cursors ?? [[0, -1]];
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
