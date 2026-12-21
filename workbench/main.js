import { View, div } from "gpui-kit"
import { v_flex, h_flex, InputState, Input } from "gpui-base"
import { appHome, checking, exec, props, theme } from "herdr"

const people = {product:"产品负责人", developer:"开发", reviewer:"复核", panel:"本地讨论"}
const person = name => people[name] ?? name ?? "未派单"
const work = {DONE:"已交件", BLOCKED:"执行受阻", NO_RECEIPT:"未收件"}
const verdict = {FAIL:"未通过", PASS:"通过", UNDECIDED:"待判断"}

export default class Workbench extends View {
  init(_, cx) {
    const bound = props() ?? {}
    this.task = bound.task ?? "export"
    this.project = bound.project
    this.viewer = bound.viewer
    this.search = InputState.new({placeholder:"搜索本任务的原话、证据或编号"})
    this.input = InputState.new({placeholder:"发一条讨论消息，不改变任务范围"})
    this.search.on("submit", (_, cx) => this.refresh(cx))
    this.input.on("submit", (_, cx) => this.post(cx))
    this.pending = false
    this.notice = ""
    if (!checking()) this.refresh(cx)
  }

  post(cx) {
    const text = this.input.value()
    if (this.pending || !text.trim()) return
    if (text.length > 2000) {
      this.notice = "消息超过 2000 字符，请缩短后重试。"
      cx.notify()
      return
    }
    this.refresh(cx, text)
  }

  refresh(cx, note) {
    if (this.pending) return
    if (!this.project || !this.viewer) {
      this.notice = "启动方须提供项目与观看席位。"
      cx.notify()
      return
    }
    const term = note ?? this.search.value()
    this.pending = true
    this.notice = ""
    cx.notify()
    cx.spawn(async cx => {
      try {
        const base = appHome()
        const res = await exec("node", [base + "/mods/workbench/room.mjs",
          note ? "note" : "view", base + "/workbench-data", this.project, this.task, term, this.viewer])
        if (res.code !== 0) throw Error("ledger unavailable")
        this.data = JSON.parse(res.stdout)
        this.query = note ? "" : term
        if (note) {
          if (this.input.value() === note) this.input.set_value("")
          this.search.set_value("")
        }
      } catch {
        this.notice = note ? "送达未知，请刷新核对。不会自动重发。" : "无法读取最新记录，请检查本地账本。"
      } finally {
        this.pending = false
        cx.notify()
      }
    })
  }

  render() {
    const t = theme(), b = this.data?.brief
    const button = (id, text, action, primary=false) => h_flex().id(id).items_center()
      .h(34).px(14).rounded(7).bg(primary ? t.solid : t.raised)
      .text_color(primary ? t.solid_foreground : t.foreground).cursor_pointer()
      .hover(s=>s.opacity(0.8)).on_click((_,cx)=>action(cx)).child(text)
    const field = state => Input.new(state).flex_1().min_w(0).h(34).px(10)
      .rounded(7).bg(t.background).border_1().border_color(t.input).text_color(t.foreground)
    const line = (title, record, color=t.muted) => h_flex().items_start().gap(10)
      .child(div().w(96).text_color(color).child(title))
      .child(div().flex_1().child((record.redacted ? "正文与引用暂不可见" : record.text) +
        (record.cand ? " · " + record.cand : "") + (record.job ? " · " + record.job : "") +
        (record.predatesRule ? " · 早于现行裁决" : "") +
        (record.dispatchPredatesRule ? " · 派单早于现行裁决" : "")))
      .child(div().text_size(11).text_color(t.dim).child("#" + record.id))
    const summary = v_flex().gap(9).p(16).bg(t.surface).rounded(10)
    if (b) {
      if (b.original) summary.child(line("原话", b.original))
      if (b.currentRule) summary.child(line("裁决  v" + b.revision, b.currentRule, t.accent))
      if (b.review) summary.child(line("验收 " + verdict[b.review.verdict], b.review, t.blocked))
      if (b.previousFailure) summary.child(line("上次未通过", b.previousFailure))
      if (b.hiddenCount) summary.child(div().child("此视图有 " + b.hiddenCount + " 笔记录全部或部分隐藏"))
      for (const e of b.reviewerCounterexamples) summary.child(line("独审反例", e, t.blocked))
      for (const e of b.otherCounterexamples) summary.child(line("其他人反例", e, t.blocked))
      for (const g of b.byOtherCandidate)
        for (const e of [...g.reviewerCounterexamples, ...g.otherCounterexamples])
          summary.child(line("其他候选 " + g.candidate, e))
      for (const l of b.lines)
        summary.child(div().child(l.line + " · " + l.job + " · 裁决 v" + l.revision + (l.voided ? " · 已作废" : "")))
      for (const e of b.questions) summary.child(line("请本人判断", e, t.accent))
    }
    const messages = (this.data?.messages ?? []).map(m=>v_flex().gap(5).py(11)
      .border_b_1().border_color(t.border).child(h_flex().items_center().gap(10)
        .child(div().font_semibold().child(person(m.actor)))
        .child(div().text_size(12).text_color(m.obsolete ? t.dim : t.muted)
          .child(m.label + (m.obsolete ? " · 已过期" : "")))
        .child(div().flex_1())
        .child(div().text_size(11).text_color(t.dim).child("#" + m.id + (m.ref ? "  ←  #" + m.ref : ""))))
      .child(div().text_color(m.obsolete ? t.muted : t.foreground).child(m.redacted ? "正文与引用暂不可见" : m.text)))
    return v_flex().size_full().min_h(0).p(22).gap(14).text_size(14).bg(t.canvas).text_color(t.foreground)
      .child(h_flex().items_center().gap(14)
        .child(div().text_size(19).font_semibold().child("协作记录  /  " + this.task))
        .child(div().flex_1())
        .child(div().text_color(t.muted).child(b ? person(b.assignee)+" · "+(b.candidate ?? "暂无候选")+" · "+work[b.work] : ""))
        .child(div().font_semibold().text_color(b?.verdict==="FAIL"?t.blocked:t.accent).child(b ? "验收"+verdict[b.verdict] : "读取中")))
      .child(h_flex().items_center().gap(10).child(field(this.search))
        .child(button("search", "搜索", cx=>this.refresh(cx)))
        .child(button("refresh", "刷新", cx=>{ if (!this.pending) {this.search.set_value(""); this.refresh(cx)} })))
      .when(Boolean(this.notice),v=>v.child(div().text_color(t.blocked).child(this.notice)))
      .child(v_flex().flex_1().min_h(0).gap(16).overflow_y_scrollbar()
        .child(summary).child(div().text_size(12).text_color(t.muted)
          .child((this.query ? "搜索结果" : "最近消息") + "   " + messages.length + " / " + (this.data?.total ?? 0)))
        .child(v_flex().children(messages)))
      .child(h_flex().items_center().gap(10).child(field(this.input))
        .child(button("post",this.pending ? "处理中" : "发到讨论",cx=>this.post(cx),true)))
  }
}
