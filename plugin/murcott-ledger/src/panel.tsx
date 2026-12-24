import { receiptTail } from '../worker/receipt-tail.mjs'
import { atom, Badge, Button, Callout, Card, CodeView, Collapsible, EmptyState, Heading, Input, plugin, read, Row, Select, set, Stack, Tabs, Tab, Text, Textarea, type PanelContext } from 'orca'

type Result = { command: string; exit: number | null; ms: number; timeout: boolean; tail: string }
type Round = { cand: string; gen: number; seat: string; said: { work: string; text: string } | null; verdict: string | null; can: string[]
  check: { state: string; reason: string | null; results: Result[] } | null }
type Judgment = { id: string; cand: string; verdict: string; text: string; unsigned: boolean }
type Counter = { id: string; cand: string; text: string; path: string | null; line: number | null; open: boolean }
type Task = { id: string; title: string; stage: string | null; rounds: Round[]; judgments: Judgment[]; counters: Counter[]; asides?: { id: string; text: string; delivery: string }[] }
type View = { source: string; writable: boolean; needsLogin?: boolean; tasks: Task[] }

const view = atom<View | null>('view', null)
const error = atom<string | null>(null)
const url = atom('')
const draft = atom('draft', { path: '', line: '', text: '' })
const aside = atom('aside', '')
const want = atom('want', '')
const root = atom('')
const page = atom('')

async function ask(name: string, input: unknown = {}): Promise<boolean> {
  try { set(view, (await plugin.request(name as never, input as never)) as View); set(error, null); return true }
  catch (e) { set(error, String((e as Error).message)); return false }
}
async function review(task: string, cand: string): Promise<void> {
  try { set(page, ((await plugin.request('ledger.review' as never, { task, cand } as never)) as { path: string }).path); set(error, null) }
  catch (e) { set(error, String((e as Error).message)) }
}
export function setup(ctx: PanelContext): void {
  ctx.subscriptions.push(plugin.on('ledger.changed' as never, () => void ask('ledger.read')))
  void ask('ledger.read')
  // Orca rests a worker after five quiet minutes, and with it the stream that reports changes.
  const timer = setInterval(() => void ask('ledger.read'), 20000)
  ctx.subscriptions.push({ dispose: () => clearInterval(timer) })
}

const STATE: Record<string, [string, 'success' | 'danger' | 'warning' | 'neutral']> = {
  passed: ['通過', 'success'], failed: ['失敗', 'danger'], running: ['執行中', 'warning'], queued: ['排隊', 'warning'],
  skipped: ['沒跑', 'neutral'], none: ['還沒跑', 'neutral'], undeclared: ['沒有宣告檢查', 'neutral'] }

// Orca refuses a whole render over 16 KiB in one text and silently keeps the last one, so a long word from
// a seat would leave an earlier round on screen. The ledger has all of it.
const clip = (s: string): string => s.length > 4000 ? `${s.slice(0, 4000)}…（共 ${s.length} 字，其餘在帳本）` : s
function Said({ said }: { said: { work: string; text: string } }) {
  const text = said.text.trim()
  if (text.length <= 600) return <Text>{`${said.work}：${text}`}</Text>
  return <Stack gap="xs"><Text>{`${said.work}：共 ${text.length} 字，這裡是最後 4000 字`}</Text><CodeView code={receiptTail(text)} maxHeight="sm" wrap /></Stack>
}

function HostCheck({ round }: { round: Round }) {
  const [word, tone] = STATE[round.check?.state ?? 'none'] ?? ['未知', 'neutral']
  return (
    <Card title="主機檢查" description="Murcott 主機在乾淨副本上自己跑的，代理的回報不會改變這張卡">
      <Stack gap="xs">
        <Row gap="xs"><Badge tone={tone}>{word}</Badge>{round.check?.reason ? <Text muted>{round.check.reason}</Text> : null}</Row>
        {(round.check?.results ?? []).map((r, i) => (
          <Collapsible key={String(i)} title={r.command} description={r.timeout ? '逾時' : `結束碼 ${r.exit ?? '—'} · ${r.ms} ms`} defaultOpen={r.exit !== 0}>
            {r.tail ? <CodeView code={r.tail} maxHeight="sm" wrap /> : <Text muted>沒有輸出</Text>}
          </Collapsible>
        ))}
      </Stack>
    </Card>
  )
}

function Returned({ task, round }: { task: Task; round: Round }) {
  const d = read(draft)
  const send = async () => {
    const line = Number(d.line)
    if (await ask('ledger.sendBack', { task: task.id, cand: round.cand, text: d.text, ...(d.path ? { path: d.path } : {}), ...(line > 0 ? { line } : {}) }))
      set(draft, { path: '', line: '', text: '' })
  }
  return (
    <Card title="退回並附反例">
      <Stack gap="xs">
        <Row gap="xs">
          <Input label="檔案" value={d.path} placeholder="sum.mjs" onChange={(path) => set(draft, { ...d, path })} />
          <Input label="行" value={d.line} placeholder="3" onChange={(line) => set(draft, { ...d, line })} />
        </Row>
        <Textarea label="反例" value={d.text} rows={3} onChange={(text) => set(draft, { ...d, text })} />
        <Row gap="xs">
          <Button tone="danger" disabled={!d.text.trim() || !round.can.includes('FAIL')} onPress={() => void send()}>退回並附反例</Button>
          <Button variant="outline" onPress={() => void review(task.id, round.cand)}>看差異</Button>
          <Button variant="outline" disabled={!round.can.includes('PASS')} onPress={() => void ask('ledger.accept', { task: task.id, cand: round.cand, text: '接受' })}>接受</Button>
        </Row>
        {read(page) ? <Text muted>{`審查檔已放在主專案的 ${read(page)}，點開就能在某一行留反例`}</Text> : null}
      </Stack>
    </Card>
  )
}

function TaskView({ task, writable }: { task: Task; writable: boolean }) {
  const round = task.rounds.at(-1)
  const text = read(aside)
  return (
    <Stack gap="md">
      <Row justify="between"><Heading>{task.title || task.id}</Heading>{round ? <Badge>{`第 ${round.gen} 輪 · ${round.cand.slice(0, 7)}`}</Badge> : null}</Row>
      {round ? <HostCheck round={round} /> : <Text muted>還沒有候選</Text>}
      {round?.said ? <Card title="代理自述" description={`${round.seat} 自己說的，不當成檢查結果`}><Said said={round.said} /></Card> : null}
      <Card title="裁決">
        <Stack gap="xs">
          {task.judgments.length === 0 ? <Text muted>還沒有裁決</Text> : null}
          {task.judgments.map((j) => (
            <Row key={j.id} gap="xs" wrap><Badge tone={j.verdict === 'PASS' ? 'success' : 'danger'}>{j.verdict === 'PASS' ? '接受' : '退回'}</Badge>
              <Text>{clip(`${j.cand.slice(0, 7)} ${j.text}`)}</Text>{j.unsigned ? <Text muted size="xs">未經裝置簽署</Text> : null}</Row>
          ))}
          {task.counters.map((c) => (
            <Row key={c.id} gap="xs" wrap><Badge tone={c.open ? 'warning' : 'neutral'}>{c.open ? '反例' : '已關閉'}</Badge>
              <Text>{clip(`${c.path ? `${c.path}${c.line ? `:${c.line}` : ''} ` : ''}${c.text}`)}</Text></Row>
          ))}
        </Stack>
      </Card>
      {writable && round && !round.verdict ? <Returned task={task} round={round} /> : null}
      {writable ? (
        <Card title="旁問" description="只進帳本，不會打進工作中的終端">
          <Stack gap="xs">
            {(task.asides ?? []).map((a) => <Text key={a.id}>{`${clip(a.text)}（送出狀態：${a.delivery}）`}</Text>)}
            <Input label="旁問" labelHidden value={text} onChange={(v) => set(aside, v)} onSubmit={async (v) => { if (await ask('ledger.aside', { task: task.id, text: v })) set(aside, '') }} />
          </Stack>
        </Card>
      ) : null}
    </Stack>
  )
}

export default function Panel() {
  const v = read(view)
  const e = read(error)
  return (
    <Stack gap="md">
      <Select label="資料來源" value={v?.source ?? 'sample'} onChange={(source) => void ask('ledger.source', { source })}
        options={[{ value: 'sample', label: '靜態樣本' }, { value: 'sqlite', label: '帳本檔（唯讀）' }, { value: 'host', label: 'Murcott 主機' }]} />
      {e ? <Callout tone="danger" title="讀取或寫入失敗">{e}</Callout> : null}
      {v?.needsLogin ? <Input label="Murcott 主機的資料目錄，Enter 就啟動" value={read(root)} onChange={(x) => set(root, x)} onSubmit={(x) => void ask('ledger.source', { source: 'host', root: x.trim() })} /> : null}
      {v?.needsLogin ? <Input label="或貼上主機印出的登入網址" type="password" value={read(url)} onChange={(x) => set(url, x)} onSubmit={async (x) => { if (await ask('host.connect', { url: x })) set(url, '') }} /> : null}
      {v?.writable ? <Input label="新需求" value={read(want)} placeholder="一句話，Enter 就派給 Claude Code" onChange={(x) => set(want, x)} onSubmit={async (x) => { if (x.trim() && await ask('ledger.start', { text: x })) set(want, '') }} /> : null}
      {!v || v.tasks.length === 0 ? <EmptyState title="沒有任務" icon="check" /> : v.tasks.length === 1
        ? <TaskView task={v.tasks[0]} writable={v.writable} />
        : <Tabs label="任務" defaultValue={v.tasks[0].id}>{v.tasks.map((t) => <Tab key={t.id} value={t.id} label={(t.title || t.id).slice(0, 12)}><TaskView task={t} writable={v.writable} /></Tab>)}</Tabs>}
    </Stack>
  )
}
