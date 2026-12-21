import { View, div } from "gpui-kit"
import { v_flex, h_flex, InputState, Input } from "gpui-base"
import { appHome, checking, exec, props, theme } from "herdr"

import { panelStrings } from "./locale.mjs"
import { WORKBENCH_MODULE, WORKBENCH_DATA_DIR } from "./product.mjs"

const validId = value => typeof value === "string" && /^[a-zA-Z0-9_.:-]{1,128}$/.test(value)

export default class Workbench extends View {
  init(_, cx) {
    const bound = props() ?? {}
    this.task = bound.task ?? "export"
    this.project = bound.project
    this.viewer = bound.viewer
    this.ui = panelStrings(bound.locale)
    this.search = InputState.new({placeholder:this.ui.searchHint})
    this.input = InputState.new({placeholder:this.ui.noteHint})
    this.search.on("submit", (_, cx) => this.refresh(cx))
    this.input.on("submit", (_, cx) => this.post(cx))
    this.pending = false
    this.status = "idle"
    this.notice = ""
    if (!checking()) this.refresh(cx)
  }

  post(cx) {
    const text = this.input.value()
    if (this.pending || this.status === "unbound" || !text.trim()) return
    if (text.length > 2000) {
      this.notice = this.ui.noteLength
      cx.notify()
      return
    }
    this.refresh(cx, text)
  }

  refresh(cx, note) {
    if (this.pending) return
    if (!validId(this.project) || !validId(this.viewer)) {
      this.status = "unbound"
      this.notice = this.ui.needIdentity
      cx.notify()
      return
    }
    const term = note ?? this.search.value()
    this.pending = true
    this.status = "loading"
    this.notice = ""
    cx.notify()
    cx.spawn(async cx => {
      try {
        const base = appHome()
        const res = await exec("node", [base + "/mods/" + WORKBENCH_MODULE + "/room.mjs",
          note ? "note" : "view", base + "/" + WORKBENCH_DATA_DIR, this.project, this.task, term, this.viewer])
        if (res.code !== 0) throw Error("ledger unavailable")
        this.data = JSON.parse(res.stdout)
        this.status = "ready"
        this.query = note ? "" : term
        if (note) {
          if (this.input.value() === note) this.input.set_value("")
          this.search.set_value("")
        }
      } catch {
        this.status = "error"
        this.notice = note ? this.ui.postError : this.ui.readError
      } finally {
        this.pending = false
        cx.notify()
      }
    })
  }

  render() {
    const t = theme(), b = this.data?.brief, ui = this.ui
    const person = name => name == null ? ui.unassigned :
      Object.hasOwn(ui.people, name) ? ui.people[name] : name
    const status = this.status === "unbound" ? ui.statusUnbound :
      this.status === "loading" ? ui.loading :
      this.status === "error" ? ui.statusError :
      b ? ui.acceptance(ui.verdict[b.verdict]) : ui.idle
    const button = (id, text, action, primary=false) => h_flex().id(id).items_center()
      .h(34).px(14).rounded(7).bg(primary ? t.solid : t.raised)
      .text_color(primary ? t.solid_foreground : t.foreground).cursor_pointer()
      .hover(s=>s.opacity(0.8)).on_click((_,cx)=>action(cx)).child(text)
    const field = state => Input.new(state).flex_1().min_w(0).h(34).px(10)
      .rounded(7).bg(t.background).border_1().border_color(t.input).text_color(t.foreground)
    const withProof = (label, e) => e.unsigned === true ? label + " · " + ui.unsigned : label
    const line = (title, record, color=t.muted) => h_flex().items_start().gap(10)
      .child(div().w(96).text_color(color).child(withProof(title, record)))
      .child(div().flex_1().child([record.redacted ? ui.redacted : record.text, record.cand, record.job,
        record.predatesRule && ui.oldRecord, record.dispatchPredatesRule && ui.oldJob]
        .filter(Boolean).join(" · ")))
      .child(div().text_size(11).text_color(t.dim).child("#" + record.id))
    const summary = v_flex().gap(9).p(16).bg(t.surface).rounded(10)
    if (b) {
      if (b.original) summary.child(line(ui.original, b.original))
      if (b.currentRule) summary.child(line(ui.ruleVersion(b.revision), b.currentRule, t.accent))
      if (b.review) summary.child(line(ui.acceptance(ui.verdict[b.review.verdict]), b.review, t.blocked))
      if (b.previousFailure) summary.child(line(ui.previousFailure, b.previousFailure))
      if (b.hiddenCount) summary.child(div().child(ui.hiddenCount(b.hiddenCount)))
      for (const e of b.reviewerCounterexamples) summary.child(line(ui.reviewerCounter, e, t.blocked))
      for (const e of b.otherCounterexamples) summary.child(line(ui.otherCounter, e, t.blocked))
      for (const g of b.byOtherCandidate)
        for (const e of [...g.reviewerCounterexamples, ...g.otherCounterexamples])
          summary.child(line(ui.otherCandidate(g.candidate), e))
      for (const l of b.lines)
        summary.child(div().child(withProof(l.line + " · " + l.job + " · " + ui.ruleVersion(l.revision) +
          (l.voided ? " · " + ui.voided : ""), l)))
      for (const e of b.questions) summary.child(line(ui.kind.ask, e, t.accent))
    }
    const messages = (this.data?.messages ?? []).map(m=>v_flex().gap(5).py(11)
      .border_b_1().border_color(t.border).child(h_flex().items_center().gap(10)
        .child(div().font_semibold().child(person(m.actor)))
        .child(div().text_size(12).text_color(m.obsolete ? t.dim : t.muted)
          .child(withProof((ui.kind[m.scope === "aside" ? "aside" : m.kind] ?? m.kind) +
            (m.obsolete ? " · " + ui.obsolete : ""), m)))
        .child(div().flex_1())
        .child(div().text_size(11).text_color(t.dim).child("#" + m.id + (m.ref ? "  ←  #" + m.ref : ""))))
      .when(m.redacted || m.text != null, v=>v
        .child(div().text_color(m.obsolete ? t.muted : t.foreground).child(m.redacted ? ui.redacted : m.text))))
    return v_flex().size_full().min_h(0).p(22).gap(14).text_size(14).bg(t.canvas).text_color(t.foreground)
      .child(h_flex().items_center().gap(14)
        .child(div().text_size(19).font_semibold().child(ui.title + "  /  " + this.task))
        .child(div().flex_1())
        .child(div().text_color(t.muted).child(b ? person(b.assignee)+" · "+(b.candidate ?? ui.noCandidate)+" · "+ui.work[b.work] : ""))
        .child(div().font_semibold().text_color(b?.verdict==="FAIL"?t.blocked:t.accent).child(status)))
      .child(h_flex().items_center().gap(10).child(field(this.search))
        .child(button("search", ui.search, cx=>this.refresh(cx)))
        .child(button("refresh", ui.refresh, cx=>{ if (!this.pending) {this.search.set_value(""); this.refresh(cx)} })))
      .when(Boolean(this.notice),v=>v.child(div().text_color(t.blocked).child(this.notice)))
      .child(v_flex().flex_1().min_h(0).gap(16).overflow_y_scrollbar()
        .child(summary).child(div().text_size(12).text_color(t.muted)
          .child((this.query ? ui.searchResults : ui.recent) + "   " + messages.length + " / " + (this.data?.total ?? 0)))
        .child(v_flex().children(messages)))
      .child(h_flex().items_center().gap(10).child(field(this.input))
        .child(button("post",this.pending ? ui.busy : ui.post,cx=>this.post(cx),true)))
  }
}
