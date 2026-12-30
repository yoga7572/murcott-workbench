import { useState } from 'react'
import { useTranslate } from '@/i18n/use-translate'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Textarea } from '@/components/ui/textarea'
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@/components/ui/dialog'
import { windowBridge } from '@/web/window-bridge'
import { lanes, refOf, type Lane, type Card, type Snapshot, type Request } from './use-board'

export type Sheet = { kind: 'new' | 'rename' | 'add' } | { kind: 'edit'; card: Card }
export function useLaneNames(): Record<Lane, string> {
  const t = useTranslate()
  return {
    todo: t('desk.todo', 'To do'),
    doing: t('desk.doing', 'In progress'),
    review: t('desk.review', 'In review'),
    done: t('desk.done', 'Done')
  }
}
export const choiceStyle = 'rounded-md border bg-background px-2 py-1.5 min-w-0 max-w-full text-sm'
export function BoardEditor({
  sheet,
  data,
  close,
  act,
  busy,
  error
}: {
  sheet: Sheet
  data: Snapshot
  close: () => void
  act: (request: Request) => Promise<boolean>
  busy: boolean
  error: string
}): React.JSX.Element {
  const t = useTranslate()
  const names = useLaneNames()
  const editing = sheet.kind === 'edit' ? sheet.card : undefined
  const board = sheet.kind === 'rename' ? data.board : undefined
  const isBoard = sheet.kind === 'new' || sheet.kind === 'rename'
  const [name, setName] = useState(editing?.title ?? board?.name ?? '')
  const [body, setBody] = useState(editing?.body ?? '')
  const [goal, setGoal] = useState(board?.goal ?? '')
  const [lead, setLead] = useState(board?.lead ?? '')
  const [evidence, setEvidence] = useState(editing?.evidence ?? '')
  const [agent, setAgent] = useState(editing?.agent ?? board?.agent ?? '')
  const [project, setProject] = useState(
    data.projects.find((p) => p.root === board?.cwd)?.id ?? (board?.cwd ? 'missing' : '')
  )
  const [column, setColumn] = useState(editing?.column ?? 'todo')
  const [removing, ask] = useState(false)
  const [screen, setScreen] = useState<string>()
  const [follow, setFollow] = useState('')
  const heading = {
    new: t('desk.create', 'New board'),
    rename: t('desk.settings', 'Board settings'),
    add: t('desk.add', 'Add card'),
    edit: t('desk.edit', 'Card details')
  }
  const changed =
    editing &&
    (name !== editing.title ||
      body !== editing.body ||
      evidence !== (editing.evidence ?? '') ||
      agent !== (editing.agent ?? ''))
  const moving = editing && column !== editing.column
  const stale =
    editing && data.cards.find((c) => c.id === editing.id)?.updatedAt !== editing.updatedAt
  const live = editing?.chat && editing.chat.status !== 'gone'
  const available = !busy && !changed && !moving && !stale
  async function submit(q: Request): Promise<void> {
    if (await act({ ...q, ...(editing ? refOf(editing) : {}) })) {
      close()
    }
  }
  async function readScreen(): Promise<void> {
    if (!editing) {
      return
    }
    try {
      const output = (await windowBridge()!.board!({
        action: 'screen',
        board: data.board?.id,
        ...refOf(editing)
      })) as { text: string; complete: boolean }
      setScreen((output.complete ? '' : '…\n') + output.text)
    } catch (e) {
      setScreen(String(e))
    }
  }
  return (
    <Dialog
      open
      onOpenChange={(v) => {
        if (!v && !busy) {
          close()
        }
      }}
    >
      <DialogContent className="max-h-[88vh] overflow-auto" aria-busy={busy}>
        <DialogTitle>{heading[sheet.kind]}</DialogTitle>
        <DialogDescription>
          {isBoard
            ? t(
                'desk.local',
                'Cards stay on this computer. Starting an agent requires your confirmation.'
              )
            : t(
                'desk.scope',
                'Moving a card only changes its status. Confirm separately to start work. Check notes are not sent.'
              )}
        </DialogDescription>
        <form
          className="flex flex-col gap-3 text-sm"
          onSubmit={(event) => {
            event.preventDefault()
            if (busy || stale || removing || !name.trim() || project === 'missing') {
              return
            }
            void submit(
              isBoard
                ? { action: sheet.kind, name, agent, project, goal, lead }
                : {
                    action: sheet.kind,
                    title: name,
                    body,
                    agent,
                    ...(editing ? { evidence } : {}),
                    ...(moving ? { column } : {})
                  }
            )
          }}
        >
          <fieldset disabled={busy || removing} className="flex min-w-0 flex-col gap-3">
            <label className="grid gap-1">
              {isBoard ? t('desk.name', 'Board name') : t('desk.title', 'Title')}
              <Input
                data-board-name=""
                autoFocus
                required
                value={name}
                onChange={(e) => setName(e.target.value)}
              />
            </label>
            {isBoard && (
              <>
                <label className="grid gap-1">
                  {t('desk.goal', 'Project goal')}
                  <Textarea
                    data-board-goal=""
                    rows={2}
                    maxLength={1000}
                    value={goal}
                    onChange={(e) => setGoal(e.target.value)}
                  />
                </label>
                <label className="grid gap-1">
                  {t('desk.lead', 'Coordinator · name only')}
                  <Input
                    data-board-lead=""
                    maxLength={100}
                    value={lead}
                    onChange={(e) => setLead(e.target.value)}
                  />
                </label>
              </>
            )}
            {isBoard ? (
              <label className="grid gap-1">
                {t('desk.project', 'Project')}
                <select
                  className={choiceStyle}
                  value={project}
                  onChange={(e) => setProject(e.target.value)}
                >
                  <option value="">{t('desk.none', 'No project')}</option>
                  {project === 'missing' && (
                    <option disabled value="missing">
                      {board?.cwd}
                    </option>
                  )}
                  {data.projects.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.root}
                    </option>
                  ))}
                </select>
              </label>
            ) : (
              <label className="grid gap-1">
                {t('desk.description', 'Task and acceptance criteria')}
                <Textarea value={body} rows={5} onChange={(e) => setBody(e.target.value)} />
              </label>
            )}
            <div className="flex flex-wrap gap-3">
              <label className="grid flex-1 gap-1">
                {t('desk.agent', 'Agent')}
                <select
                  className={choiceStyle}
                  disabled={!!live}
                  value={agent}
                  onChange={(e) => setAgent(e.target.value)}
                >
                  <option value="">
                    {isBoard || !data.board?.agent
                      ? t('desk.noAgent', 'Unassigned')
                      : data.board?.agent}
                  </option>
                  <option value="codex">Codex</option>
                  <option value="claude">Claude Code</option>
                </select>
              </label>
              {editing && (
                <label className="grid flex-1 gap-1">
                  {t('desk.status', 'Status')}
                  <select
                    className={choiceStyle}
                    data-board-lane=""
                    value={column}
                    onChange={(e) => setColumn(e.target.value as Lane)}
                  >
                    {lanes.map((l) => (
                      <option key={l} value={l}>
                        {names[l]}
                      </option>
                    ))}
                  </select>
                </label>
              )}
            </div>
            {editing && (
              <label className="grid gap-1">
                {t('desk.evidence', 'Verification notes · stored on this Mac')}
                <Textarea
                  data-check-notes=""
                  rows={3}
                  maxLength={5000}
                  placeholder={t('desk.checkHint', 'Who checked which version? What happened?')}
                  value={evidence}
                  onChange={(e) => setEvidence(e.target.value)}
                />
              </label>
            )}
            {editing?.lastReply && <p className="whitespace-pre-wrap">{editing.lastReply}</p>}
            {live && editing && (
              <>
                <Button type="button" variant="outline" onClick={() => void readScreen()}>
                  {t('desk.screen', 'Read terminal output')} · {editing.chat?.status}
                </Button>
                {screen !== undefined && (
                  <pre className="max-h-52 overflow-auto whitespace-pre-wrap break-all text-xs">
                    {screen}
                  </pre>
                )}
                <Textarea
                  rows={2}
                  placeholder={t('desk.follow', 'Follow up in this card’s session')}
                  value={follow}
                  onChange={(e) => setFollow(e.target.value)}
                />
                <Button
                  type="button"
                  disabled={!available || !follow.trim() || !data.online}
                  variant="secondary"
                  onClick={() => void submit({ action: 'send', text: follow })}
                >
                  {t('desk.send', 'Review and send')}
                </Button>
              </>
            )}
          </fieldset>
          {(error || stale) && (
            <p role="alert" className="text-destructive">
              {stale
                ? t('desk.stale', 'The card changed. Reopen it to see the latest version.')
                : error}
            </p>
          )}
          {removing && (
            <p role="alert">
              {t('desk.removeAsk', 'Permanently delete this from this computer?')} {name}
            </p>
          )}
          <div className="flex flex-wrap items-center justify-end gap-2">
            {(editing || board) && (
              <Button
                type="button"
                variant={removing ? 'destructive' : 'ghost'}
                className="mr-auto"
                disabled={
                  busy ||
                  !!stale ||
                  !!(board && data.cards.length) ||
                  editing?.column === 'doing' ||
                  editing?.chat?.status === 'working'
                }
                onClick={() => {
                  if (removing) {
                    void submit({ action: editing ? 'remove' : 'delete' })
                  } else {
                    ask(true)
                  }
                }}
              >
                {removing ? t('desk.confirm', 'Confirm deletion') : t('desk.remove', 'Delete')}
              </Button>
            )}
            <Button
              disabled={busy}
              variant="outline"
              type="button"
              onClick={() => (removing ? ask(false) : close())}
            >
              {t('desk.cancel', 'Cancel')}
            </Button>
            {!removing && editing && !live && editing.column !== 'done' && (
              <Button
                type="button"
                variant="secondary"
                disabled={
                  !available || !data.online || !data.board?.cwd || !(agent || data.board?.agent)
                }
                onClick={() => void submit({ action: 'run' })}
              >
                {t('desk.run', 'Review and start')}
              </Button>
            )}
            {!removing && (
              <Button
                type="submit"
                disabled={!name.trim() || busy || !!stale || project === 'missing'}
              >
                {t('desk.save', 'Save')}
              </Button>
            )}
          </div>
        </form>
      </DialogContent>
    </Dialog>
  )
}
