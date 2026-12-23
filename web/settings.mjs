import {S, $, tr, num, taskRow, key, backend, words, refusal, count, space, date, seatName, lang, useLocale, keep, clock, took, list, strings} from "./state.mjs";
import {el, box, btn, avatar, copyText} from "./bits.mjs";
import {locales} from "./model.mjs";
import {inlineWrite, inlineIssue, releaseAsk, busy, canWrite} from "./forms.mjs";
import {show, segment, api, writes, invalidate, paint, requireLogin} from "./net.mjs";

const NAMES = {en: "English", "zh-Hans": "简体中文", "zh-Hant": "繁體中文"};
let saving = false, issue = "", pairing = false, pairIssue = "", pairTimer = null;
export function applyTheme() {
  const t = ["light", "dark"].includes(S.theme) ? S.theme : "";
  if (t) document.documentElement.dataset.theme = t; else delete document.documentElement.dataset.theme;
  const dark = t ? t === "dark" : matchMedia("(prefers-color-scheme:dark)").matches;
  $("themeColor").content = dark ? "#2a2a2a" : "#f5f5f5";
}
matchMedia("(prefers-color-scheme:dark)").addEventListener("change", applyTheme);
async function setLocale(next) {
  if (!S.auth || saving || !navigator.onLine) return;
  const pending = writes.pending("settings");
  if (pending) next = pending.body.locale;
  if (![...locales, "system"].includes(next)) return;
  saving = true; issue = ""; paint();
  try { await writes.write("settings", "/ui/settings", {locale: next}, api); useLocale(next); invalidate(); }
  catch (err) {
    if (err.status === 401) return requireLogin("session");
    issue = err.definite ? refusal(err.code, err.detail, err.why) : "retrySame";
  } finally { saving = false; paint(); }
}
async function pair() {
  if (pairing || !S.auth || !navigator.onLine) return;
  pairing = true; pairIssue = ""; paint();
  try {
    const r = await api("/ui/pair", {}), left = Date.parse(r.expires) - Date.now();
    if (typeof r.url !== "string" || !(left > 0)) throw new Error("pair");
    clearTimeout(pairTimer);
    // Shown once, never stored, and gone when it stops working.
    S.pair = {url: r.url, expires: r.expires}; pairTimer = setTimeout(() => { S.pair = null; paint(); }, left);
  } catch (err) {
    if (err.status === 401) return requireLogin("session");
    pairIssue = err.status === 404 ? "pairMissing" : "pairError";
  } finally { pairing = false; paint(); }
}
const local = url => { try { return ["127.0.0.1", "localhost", "[::1]"].includes(new URL(url).hostname); } catch { return false; } };
const setting = (title, note, ...nodes) => box("div", "setting", box("div", "two", el("h2", title), note ? el("p", note, "sub") : null), ...nodes);
const pick = (k, options, now, set, off) => {
  const n = box("div", "segment", ...options.map(([v, label]) => btn(k + v, label, () => set(v), {on: v === now, off})));
  n.setAttribute("role", "group"); return n;
};
// Who holds a place. Only finished, clean work can give it back; the host says which.
function copies() {
  const w = S.state?.worktrees; if (!w) return null;
  return box("section", "sheet", setting(tr("copies"), tr("copiesNote"), el("span", tr("copiesUsed", {n: num(w.used), max: num(w.max)}), "small")),
    ...list(w.held).map(x => {
      const k = key("release", x.ref), b = busy(k);
      return box("div", "setting", avatar(x.seat), box("div", "two", el("h2", taskRow(x.task)?.title ?? tr("task")), el("p", tr(x.release ? "copyFree" : "copyHeld"), "sub")),
        b?.ask ? null : x.release || b ? btn(k, tr(b?.busy ? "busy" : b?.retry ? "retry" : "do_release"), () => inlineWrite(k, "/ui/dispatch/" + segment(x.ref) + "/release", {}), {cls: "small", off: !canWrite() || !!b?.busy}) :
          btn("held-" + x.ref, tr("openTask"), () => show("task", {task: x.task, ref: x.ref}), {cls: "link"}), inlineIssue(k), releaseAsk(x.ref));
    }));
}
// What was released or tidied up. Only this button, or time, deletes anything of it for good.
let emptying = null;
function recycled() {
  const r = S.state?.recycle; if (!r) return null;
  const items = list(r.items), legacy = list(r.legacy), k = key("recycle"), b = busy(k), ids = items.map(x => x.id);
  const go = items => { emptying = null; inlineWrite(k, "/ui/recycle/empty", {items}); };
  const ask = emptying && !b?.busy && !b?.retry ? box("div", "confirm", el("p", count("emptyAsk", emptying.length)),
    box("div", "actions", btn("yes-" + k, count("emptyYes", emptying.length), () => go(emptying), {cls: "small", off: !canWrite()}),
      btn("no-" + k, tr("cancel"), () => { emptying = null; paint(); }, {cls: "ghost small"}))) : null;
  ask?.setAttribute("role", "alert");
  return box("section", "sheet",
    setting(tr("recycle"), tr("recycleNote", {n: num(r.days)}), ask || !items.length && !b ? null :
      btn(k, tr(b?.busy ? "busy" : b?.retry ? "retry" : "emptyRecycle"), () => { if (b?.retry) go(ids); else { emptying = ids; paint(); } }, {cls: "small", off: !canWrite() || !!b?.busy}),
      items.length || legacy.length ? null : el("span", tr("recycleEmpty"), "small"), inlineIssue(k), ask),
    ...items.map(x => {
      const path = el("code", x.path), row = box("div", "setting", avatar(x.seat), box("div", "two", el("h2", taskRow(x.task)?.title ?? tr("task")),
        el("p", strings(seatName(x.seat), tr(x.role), tr("round", {n: num(x.gen)}), space(x.bytes)), "sub"),
        el("p", tr("recycledAt", {at: date(x.at), until: date(x.until)}), "sub")),
        btn("copy-" + x.id, tr("copyPath"), ev => copyText(x.path, ev.currentTarget, path), {cls: "small", i: "copy"}),
        box("p", "where small", el("span", tr("isAt")), path), box("p", "where small", el("span", tr("wasAt")), el("code", x.from)));
      row.dataset.key = "recycled-" + x.id; return row;
    }),
    ...legacy.map(x => box("div", "setting", box("div", "two",
      el("h2", tr("recycleLegacy")), x.task ? el("p", taskRow(x.task)?.title || x.task, "sub") : null,
      box("p", "where small", el("span", tr("isAt")), el("code", x.path)),
      x.from ? box("p", "where small", el("span", tr("wasAt")), el("code", x.from)) : null))));
}
export function settingsPage() {
  const waiting = writes.pending("settings"), field = S.pair && el("code", S.pair.url, "url");
  const left = S.pair && el("span", tr("expiresIn", {t: took(Date.parse(S.pair.expires) - Date.now())}));
  if (left) left.dataset.until = S.pair.expires;
  return box("div", "settings",
    el("h1", tr("settings")),
    box("section", "sheet",
      setting(tr("language"), tr("languageNote"), pick("locale-", [...locales.map(l => [l, NAMES[l]]), ["system", tr("followSystem")]], lang.setting, setLocale, saving || !!waiting || !navigator.onLine),
        waiting && !saving ? btn("locale-retry", tr("retry"), () => setLocale(lang.setting), {cls: "small"}) : null, issue ? el("p", words(issue), "issue") : null),
      setting(tr("theme"), tr("themeNote"), pick("theme-", ["light", "dark", "system"].map(t => [t, tr("theme_" + t)]), S.theme, t => { S.theme = t; keep("theme", t); applyTheme(); paint(); }))),
    box("section", "sheet",
      setting(tr("pair"), tr("pairNote"), S.pair ? null : btn("pair", tr(pairing ? "busy" : "pairMake"), pair, {off: pairing || !navigator.onLine}), pairIssue ? el("p", tr(pairIssue), "issue") : null),
      S.pair ? box("div", "pair", field, box("div", "actions", btn("pair-copy", tr("copyLink"), ev => copyText(S.pair.url, ev.currentTarget, field), {i: "copy"}), btn("pair-drop", tr("hide"), () => { S.pair = null; paint(); }, {cls: "ghost"})),
        box("p", "small", el("span", tr("worksOnce")), left, el("span", tr("until", {t: clock(S.pair.expires)}))), local(S.pair.url) ? el("p", tr("pairLocal"), "small needs") : null) : null),
    box("section", "sheet",
      ...list(S.state?.seats).map(s => box("div", "setting", avatar(s.id), box("div", "two", el("h2", s.name), el("p", s.vendor ?? "", "sub")), el("span", tr({received: "stage_received", working: "stage_working"}[s.state] ?? s.state ?? "unknown"), "small"))),
      setting(tr("terminalBackend"), null, el("span", strings(backend(), tr(S.state?.terminal?.reachable ? "reachable" : "unreachable")), "small " + (S.state?.terminal?.reachable ? "" : "bad")))),
    copies(), recycled(),
    btn("reload", tr("reload"), () => location.reload(), {cls: "ghost small"}));
}
