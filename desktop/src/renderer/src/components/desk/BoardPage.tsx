// Adapted from Alma desktop-native/internal/app/bd_page.go. The board and Items live in
// different stores. Linking a conversation never creates another executable request.
import { Suspense, useRef, useState } from 'react'
import {
  Plus,
  Settings2,
  SquareKanban,
  RefreshCw,
  List,
  Inbox,
  Files,
  ClipboardCheck,
  Target,
  UserRound
} from 'lucide-react'
import { useTranslate } from '@/i18n/use-translate'
import { Button } from '@/components/ui/button'
import { BoardEditor, choiceStyle, useLaneNames, type Sheet } from './BoardEditor'
import { BoardItems } from './BoardItems'
import { Results } from './artifacts/ReplyResults'
import { useBoard, lanes, refOf, type Card, type Lane } from './use-board'

export default function BoardPage(): React.JSX.Element {
  const t = useTranslate()
  const names = useLaneNames()
  const { data, act, refresh, error, busy } = useBoard()
  const [sheet, edit] = useState<Sheet | null>(null)
  const dragging = useRef<Card | null>(null)
  const [dropTarget, target] = useState<Lane | null>(null)
  const [filter, choose] = useState<'all' | 'waiting' | 'review'>('all')
  const [list, showList] = useState(false)
  const [results, showResults] = useState<string>()
  const [inbox, showInbox] = useState(false)
  const waiting = filter === 'waiting'
  const review = filter === 'review'
  const filtered = filter !== 'all'
  const board = data?.board
  const visibleCards = data?.cards.filter((card) =>
    waiting ? card.needsYou : !review || card.column === 'review'
  )
  function stop(): void {
    dragging.current = null
    target(null)
  }
  function move(column: Lane, index?: number): void {
    const card = dragging.current
    stop()
    if (!card || busy || filtered || list) {
      return
    }
    void act({ action: 'move', ...refOf(card), column, index })
  }
  const create = (
    <Button size="sm" data-new-board="" disabled={busy} onClick={() => edit({ kind: 'new' })}>
      <Plus className="size-4" />
      {t('desk.create', 'New board')}
    </Button>
  )
  return (
    <div
      className="@container/results relative flex min-h-0 min-w-0 flex-1 bg-background"
      data-desk-board=""
    >
      <div className="relative flex min-h-0 min-w-0 flex-1 flex-col">
        <div className="flex shrink-0 flex-wrap items-center gap-1 border-b px-4 py-1.5">
          <div className="inline-flex rounded-lg bg-muted p-0.5">
            {(['board', 'list'] as const).map((view) => (
              <Button
                key={view}
                size="sm"
                data-view={view}
                variant={list === (view === 'list') ? 'outline' : 'ghost'}
                aria-pressed={list === (view === 'list')}
                onClick={() => {
                  stop()
                  showList(view === 'list')
                }}
              >
                {view === 'list' ? (
                  <List className="size-4" />
                ) : (
                  <SquareKanban className="size-4" />
                )}
                {view === 'list' ? t('desk.list', 'List') : t('desk.board', 'Board')}
              </Button>
            ))}
          </div>
          <Button
            data-needs-you=""
            size="sm"
            variant={waiting ? 'secondary' : 'ghost'}
            aria-pressed={waiting}
            onClick={() => {
              stop()
              choose(waiting ? 'all' : 'waiting')
            }}
          >
            {t('desk.onlyNeeds', 'Only show requests for me')}
          </Button>
          <Button
            size="sm"
            data-review=""
            variant={review ? 'secondary' : 'ghost'}
            aria-pressed={review}
            onClick={() => {
              stop()
              choose(review ? 'all' : 'review')
            }}
          >
            <ClipboardCheck className="size-4" />
            {t('desk.review', 'In review')}{' '}
            {data?.cards.filter((c) => c.column === 'review').length ?? 0}
          </Button>
          {board && (
            <Button
              size="sm"
              data-results=""
              className="ml-auto"
              variant={results === board.id ? 'secondary' : 'ghost'}
              aria-expanded={results === board.id}
              onClick={() => showResults(results === board.id ? undefined : board.id)}
            >
              <Files className="size-4" />
              {t('desk.results', 'Results')}{' '}
              {data?.cards.filter((c) => c.results?.length).length || ''}
            </Button>
          )}
          <Button
            size="sm"
            data-all-items=""
            variant={inbox ? 'secondary' : 'ghost'}
            aria-expanded={inbox}
            onClick={() => showInbox(!inbox)}
          >
            <Inbox className="size-4" />
            {t('desk.allMessages', 'All project messages')}
          </Button>
        </div>
        {inbox && <BoardItems waiting={false} />}
        {board && (board.goal || board.lead || board.cwd) && (
          <div className="flex flex-wrap items-center gap-3 px-4 pt-3 text-sm text-muted-foreground">
            {board.goal && (
              <span className="flex min-w-0 flex-1 items-start gap-2 text-foreground" data-goal="">
                <Target className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
                <span className="line-clamp-2 [overflow-wrap:anywhere]" title={board.goal}>
                  {board.goal}
                </span>
              </span>
            )}
            {board.lead && (
              <span className="flex min-w-0 max-w-[40%] items-center gap-1 text-xs" data-lead="">
                <UserRound className="size-4 shrink-0" />
                <span className="truncate" title={board.lead}>
                  {t('desk.coordinator', 'Coordinator')} · {board.lead}
                </span>
              </span>
            )}
            {board?.cwd && (
              <span className="ml-auto truncate text-xs text-muted-foreground" title={board.cwd}>
                {t('desk.project', 'Project')} · {board.cwd.split(/[\\/]/).findLast(Boolean)}
              </span>
            )}
          </div>
        )}
        {data && !board && (
          <div className="flex flex-1 flex-col items-center justify-center gap-3 overflow-auto py-8">
            <SquareKanban className="size-6 text-muted-foreground/60" />
            <h1 className="text-sm font-medium">
              {t('desk.arrange', 'Organize work for your agents')}
            </h1>
            {create}
          </div>
        )}
        {board && data && (
          <>
            <div className="flex flex-wrap items-center gap-2 border-b px-4 py-2">
              <select
                aria-label={t('desk.board', 'Board')}
                className={`${choiceStyle} max-w-[45%] font-medium`}
                value={board.id}
                disabled={busy}
                onChange={(e) => {
                  stop()
                  showResults(undefined)
                  choose('all')
                  void refresh(e.target.value)
                }}
              >
                {data.boards.map((b) => (
                  <option key={b.id} value={b.id}>
                    {b.name}
                  </option>
                ))}
              </select>
              <Button
                size="sm"
                variant="ghost"
                data-board-settings=""
                aria-label={t('desk.settings', 'Board settings')}
                disabled={busy}
                onClick={() => edit({ kind: 'rename' })}
              >
                <Settings2 className="size-4" />
              </Button>
              <span className="mr-auto text-xs text-muted-foreground" role="status">
                {data.online
                  ? t('desk.online', 'Terminal connected')
                  : t('desk.offline', 'Terminal offline · Local board')}
              </span>
              <Button
                size="sm"
                variant="ghost"
                disabled={busy}
                aria-label={t('desk.refresh', 'Refresh')}
                onClick={() => void refresh()}
              >
                <RefreshCw className="size-4" />
              </Button>
              {create}
              <Button
                data-add-card=""
                size="sm"
                variant="outline"
                disabled={busy}
                onClick={() => edit({ kind: 'add' })}
              >
                <Plus className="size-4" />
                {t('desk.add', 'Add card')}
              </Button>
            </div>
            {filtered && !visibleCards?.length && (
              <div role="status" className="m-auto p-3 text-sm text-muted-foreground">
                {review
                  ? t('desk.noReview', 'No cards to review')
                  : t('desk.noneWaiting', 'No cards on this board need your input')}
              </div>
            )}
            <div
              className={
                list
                  ? 'flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto p-3 empty:hidden'
                  : 'flex min-h-0 flex-1 gap-2.5 overflow-x-auto p-3 empty:hidden'
              }
            >
              {lanes.map((column) => {
                const cards = (visibleCards ?? [])
                  .filter((c) => c.column === column)
                  .sort((a, b) => a.order - b.order)
                if (filtered && !cards.length) {
                  return null
                }
                return (
                  <section
                    key={column}
                    className={
                      list
                        ? 'shrink-0'
                        : 'flex min-w-[210px] flex-1 flex-col rounded-lg bg-muted/40 px-2 pb-2 data-[over=true]:ring-1 data-[over=true]:ring-ring'
                    }
                    data-lane={column}
                    data-over={dropTarget === column}
                    onDragOver={(e) => {
                      if (dragging.current) {
                        e.preventDefault()
                        target(column)
                      }
                    }}
                    onDrop={(e) => {
                      if (dragging.current) {
                        e.preventDefault()
                        move(column, cards.length)
                      }
                    }}
                  >
                    <h2 className="flex h-10 shrink-0 items-center gap-2 px-1 text-sm font-medium">
                      <span
                        aria-hidden="true"
                        className={
                          'size-2 rounded-full ' +
                          {
                            todo: 'bg-zinc-400',
                            doing: 'bg-blue-500',
                            review: 'bg-amber-500',
                            done: 'bg-emerald-500'
                          }[column]
                        }
                      />
                      {names[column]}
                      <span className="text-xs text-muted-foreground">{cards.length}</span>
                    </h2>
                    <div className="flex min-h-0 flex-col gap-1.5 overflow-y-auto">
                      {cards.map((card, index) => (
                        <button
                          key={card.id}
                          type="button"
                          className={
                            list
                              ? 'flex w-full flex-wrap items-center gap-x-4 gap-y-1 border-b px-2 py-2 text-left text-sm hover:bg-muted [&>span:first-child]:min-w-40 [&>span:first-child]:flex-1'
                              : 'flex w-full shrink-0 flex-col gap-1.5 rounded-lg border bg-background p-3 text-left text-sm shadow-sm hover:border-foreground/30'
                          }
                          draggable={!busy && !filtered && !list}
                          disabled={busy}
                          onClick={() => edit({ kind: 'edit', card })}
                          onDragStart={(e) => {
                            dragging.current = card
                            e.dataTransfer.effectAllowed = 'move'
                            e.dataTransfer.setData('application/x-murcott-card', card.id)
                          }}
                          onDragEnd={stop}
                          onDrop={(e) => {
                            const active = dragging.current
                            if (!active) {
                              return
                            }
                            e.preventDefault()
                            e.stopPropagation()
                            const bounds = e.currentTarget.getBoundingClientRect()
                            const offset =
                              index + Number(e.clientY > bounds.top + bounds.height / 2)
                            move(
                              column,
                              offset - Number(active.column === column && active.order < offset)
                            )
                          }}
                        >
                          <span className="line-clamp-3 break-words font-medium [overflow-wrap:anywhere]">
                            {card.title}
                          </span>
                          {!list && card.body && (
                            <span className="line-clamp-3 break-words whitespace-pre-wrap text-xs leading-5 text-muted-foreground [overflow-wrap:anywhere]">
                              {card.body}
                            </span>
                          )}
                          <span className="text-xs text-muted-foreground">
                            {card.chat?.agent ||
                              card.agent ||
                              board.agent ||
                              t('desk.noAgent', 'Unassigned')}{' '}
                            {card.needsYou ? t('desk.needs', 'Needs you') : card.chat?.status}
                          </span>
                          {!!card.results?.length && (
                            <span className="inline-flex items-center gap-1 text-xs text-muted-foreground">
                              <Files className="size-3.5" />
                              {t('desk.results', 'Results')} · v{card.results.length}
                            </span>
                          )}
                          {card.evidence && (
                            <span className="inline-flex items-center gap-1 text-xs text-muted-foreground">
                              <ClipboardCheck className="size-3.5" />
                              {t('desk.notes', 'Has verification notes')}
                            </span>
                          )}
                          {card.error && (
                            <span className="text-xs text-destructive">{card.error}</span>
                          )}
                        </button>
                      ))}
                    </div>
                  </section>
                )
              })}
            </div>
          </>
        )}
        {!data && !error && (
          <div role="status" className="m-auto text-sm text-muted-foreground">
            {t('desk.loading', 'Loading board…')}
          </div>
        )}
        {!sheet && (error || data?.problem) && (
          <div
            className="flex items-center justify-between gap-2 p-3 text-sm text-destructive"
            role="alert"
          >
            {error || data?.problem}
            <Button size="sm" variant="ghost" onClick={() => void refresh()}>
              {t('desk.refresh', 'Refresh')}
            </Button>
          </div>
        )}
        {data && sheet && (
          <BoardEditor
            sheet={sheet}
            data={data}
            close={() => edit(null)}
            act={act}
            busy={busy}
            error={error}
          />
        )}
      </div>
      {results && board?.id === results && (
        <Suspense fallback={null}>
          <Results key={results} boardId={results} close={() => showResults(undefined)} />
        </Suspense>
      )}
    </div>
  )
}
