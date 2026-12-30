// Adapted from Alma desktop-native/internal/app/bd_page.go. The board and Items live in
// different stores. Linking a conversation never creates another executable request.
import { useRef, useState } from 'react'
import { Plus, Settings2, SquareKanban, RefreshCw } from 'lucide-react'
import { useTranslate } from '@/i18n/use-translate'
import { Button } from '@/components/ui/button'
import { BoardEditor, choiceStyle, useLaneNames, type Sheet } from './BoardEditor'
import { BoardItems } from './BoardItems'
import { useBoard, lanes, refOf, type Card, type Lane } from './use-board'

export default function BoardPage(): React.JSX.Element {
  const t = useTranslate()
  const names = useLaneNames()
  const { data, act, refresh, error, busy } = useBoard()
  const [sheet, edit] = useState<Sheet | null>(null)
  const dragging = useRef<Card | null>(null)
  const [dropTarget, target] = useState<Lane | null>(null)
  const [waiting, setWaiting] = useState(false)
  const board = data?.board
  const visibleCards = waiting ? data?.cards.filter((card) => card.needsYou) : data?.cards
  function stop(): void {
    dragging.current = null
    target(null)
  }
  function move(column: Lane, index?: number): void {
    const card = dragging.current
    stop()
    if (!card || busy || waiting) {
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
    <div className="relative flex min-h-0 min-w-0 flex-1 flex-col bg-background" data-desk-board="">
      <div className="flex shrink-0 items-center gap-2 border-b px-4 py-1.5">
        <Button
          data-needs-you=""
          size="sm"
          variant={waiting ? 'secondary' : 'ghost'}
          aria-pressed={waiting}
          onClick={() => {
            stop()
            setWaiting(!waiting)
          }}
        >
          {t('desk.onlyNeeds', 'Only show requests for me')}
        </Button>
        {board?.cwd && (
          <span className="ml-auto truncate text-xs text-muted-foreground" title={board.cwd}>
            {t('desk.project', 'Project')} · {board.cwd.split(/[\\/]/).findLast(Boolean)}
          </span>
        )}
      </div>
      <BoardItems waiting={waiting} />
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
              onChange={(e) => void refresh(e.target.value)}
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
          {waiting && !visibleCards?.length && (
            <div role="status" className="m-auto p-3 text-sm text-muted-foreground">
              {t('desk.noneWaiting', 'No cards on this board need your input')}
            </div>
          )}
          <div className="flex min-h-0 flex-1 gap-2.5 overflow-x-auto p-3 empty:hidden">
            {lanes.map((column) => {
              const cards = (visibleCards ?? [])
                .filter((c) => c.column === column)
                .sort((a, b) => a.order - b.order)
              if (waiting && !cards.length) {
                return null
              }
              return (
                <section
                  key={column}
                  className="flex min-w-[236px] flex-1 flex-col rounded-lg bg-muted/40 px-2 pb-2 data-[over=true]:ring-1 data-[over=true]:ring-ring"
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
                    {names[column]}
                    <span className="text-xs text-muted-foreground">{cards.length}</span>
                  </h2>
                  <div className="flex min-h-0 flex-col gap-1.5 overflow-y-auto">
                    {cards.map((card, index) => (
                      <button
                        key={card.id}
                        type="button"
                        className="flex w-full shrink-0 flex-col gap-1.5 rounded-lg border bg-background p-3 text-left text-sm shadow-sm hover:border-foreground/30"
                        draggable={!busy && !waiting}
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
                          const offset = index + Number(e.clientY > bounds.top + bounds.height / 2)
                          move(
                            column,
                            offset - Number(active.column === column && active.order < offset)
                          )
                        }}
                      >
                        <span className="line-clamp-3 break-words font-medium [overflow-wrap:anywhere]">
                          {card.title}
                        </span>
                        {card.body && (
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
  )
}
