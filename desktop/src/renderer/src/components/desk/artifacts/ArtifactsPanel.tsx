// Adapted from krl-gr/upcomputer @ c9b87f679c9eb75456a23079f47e33cafdd9ef6b
// packages/tasks-web/src/artifacts/ui. MIT, see desktop/resources/licenses/upcomputer-MIT.txt.
// The window owns the selected board. Save an explicit copy, never the whole chat.
import { useState } from 'react'
import Markdown from 'react-markdown'
import remarkGfm from 'remark-gfm'
import { ArrowLeft, FilePlus2, FileText, History, X } from 'lucide-react'
import { useTranslate } from '@/i18n/use-translate'
import { Button } from '@/components/ui/button'
import { Textarea } from '@/components/ui/textarea'
import { choiceStyle } from '../BoardEditor'
import { refOf, useBoard } from '../use-board'
import { ArtifactPill, ArtifactPillButton, PillDot } from './ArtifactPill'
import { ArtifactRow } from './ArtifactRow'
import { VersionList } from './VersionHistory'

// A saved reply may contain HTML, file references and tracking images. Display text
// and tables without activating links, loading external resources or running scripts.
function ResultDocument({ text }: { text: string }) {
  return (
    <article
      data-result-document=""
      className="min-h-0 flex-1 select-text overflow-auto px-5 py-4 text-sm leading-6 [overflow-wrap:anywhere] [&_h1]:mb-4 [&_h1]:text-xl [&_h2]:mb-3 [&_h2]:text-lg [&_h3]:font-semibold [&_li]:ml-5 [&_ol]:list-decimal [&_p]:mb-3 [&_pre]:overflow-auto [&_pre]:rounded-lg [&_pre]:bg-muted [&_pre]:p-3 [&_table]:mb-4 [&_table]:w-full [&_td]:border [&_td]:p-2 [&_th]:border [&_th]:bg-muted [&_th]:p-2 [&_ul]:list-disc"
    >
      <Markdown
        remarkPlugins={[remarkGfm]}
        components={{
          img: ({ alt }) => <span>{alt}</span>,
          a: ({ children }) => <span>{children}</span>
        }}
      >
        {text}
      </Markdown>
    </article>
  )
}

export default function ArtifactsPanel({
  boardId,
  reply,
  close
}: {
  boardId?: string
  reply?: string
  close: () => void
}) {
  const t = useTranslate()
  const { data, error, act, busy, refresh } = useBoard(boardId)
  const [id, select] = useState('')
  const [version, show] = useState<number>()
  const [history, showHistory] = useState(false)
  const [copy, compose] = useState(reply !== undefined)
  const [draft, write] = useState('')
  const [selectedBoard, pickBoard] = useState(boardId ?? '')
  const board = data?.board?.id === selectedBoard ? data.board : undefined
  const cards = board ? (data?.cards ?? []) : []
  const results = cards.filter((c) => c.results?.length)
  const card = cards.find((c) => c.id === id)
  const revisions = card?.results ?? []
  const current = revisions.length
  const shown = version && version <= current ? version : current
  const text = reply ?? draft
  const tooLong = text.length > 100000
  function open(cardId: string) {
    select(cardId)
    showHistory(false)
    show(undefined)
  }
  async function save() {
    if (!board || !card || !text.trim() || tooLong) {
      return
    }
    if (await act({ action: 'saveResult', board: board.id, ...refOf(card), text })) {
      compose(false)
      write('')
      show(undefined)
      showHistory(false)
    }
  }
  return (
    <aside
      data-results-panel=""
      className="absolute inset-0 z-20 flex min-h-0 min-w-0 flex-col overflow-hidden border-l bg-background text-foreground @min-[760px]/results:static @min-[760px]/results:w-[42%] @min-[760px]/results:max-w-2xl @min-[760px]/results:shrink-0"
    >
      <div className="flex min-h-11 shrink-0 items-center gap-1 border-b px-2 py-1">
        {(copy || card) && reply === undefined && (
          <Button
            size="sm"
            variant="ghost"
            data-back-results=""
            aria-label={t('desk.results', 'Results')}
            disabled={busy}
            onClick={() => {
              compose(false)
              open('')
            }}
          >
            <ArrowLeft className="size-4" />
          </Button>
        )}
        <h2 className="mr-auto truncate px-1 text-sm font-medium">
          {copy
            ? reply === undefined
              ? t('desk.newResult', 'New result')
              : t('desk.reply', 'Reply')
            : (card?.title ?? t('desk.results', 'Results'))}
        </h2>
        {!copy && reply === undefined && (
          <Button
            size="sm"
            variant="ghost"
            data-new-result=""
            disabled={!cards.length || busy}
            onClick={() => compose(true)}
          >
            <FilePlus2 className="size-4" />
            {card ? t('desk.nextVersion', 'New version') : t('desk.newResult', 'New result')}
          </Button>
        )}
        <Button
          variant="ghost"
          size="sm"
          data-close-results=""
          aria-label={t('desk.close', 'Close')}
          disabled={busy}
          onClick={close}
        >
          <X className="size-4" />
        </Button>
      </div>
      {error && (
        <div role="alert" className="p-3 text-sm text-destructive">
          {error}
          <Button
            size="sm"
            variant="ghost"
            onClick={() => void refresh(selectedBoard || undefined)}
          >
            {t('desk.refresh', 'Refresh')}
          </Button>
        </div>
      )}
      {copy ? (
        <>
          {reply === undefined ? (
            <Textarea
              data-result-text=""
              className="min-h-24 flex-1 resize-none overflow-y-auto rounded-none border-0 p-4 text-sm"
              disabled={busy}
              value={draft}
              onChange={(e) => write(e.target.value)}
              placeholder={t('desk.paste', 'Paste text or a Markdown table…')}
            />
          ) : (
            <ResultDocument text={reply} />
          )}
          <div className="flex shrink-0 flex-col gap-2 border-t p-3">
            {reply !== undefined && (
              <select
                data-result-board=""
                aria-label={t('desk.board', 'Board')}
                className={choiceStyle}
                value={selectedBoard}
                disabled={busy}
                onChange={(e) => {
                  open('')
                  pickBoard(e.target.value)
                  void refresh(e.target.value)
                }}
              >
                <option disabled value="">
                  {t('desk.pickBoard', 'Choose a board')}
                </option>
                {data?.boards.map((b) => (
                  <option key={b.id} value={b.id}>
                    {b.name}
                  </option>
                ))}
              </select>
            )}
            <select
              data-result-card=""
              aria-label={t('desk.pickCard', 'Choose a card')}
              className={choiceStyle}
              value={card?.id ?? ''}
              disabled={busy || !board}
              onChange={(e) => open(e.target.value)}
            >
              <option disabled value="">
                {t('desk.pickCard', 'Choose a card')}
              </option>
              {cards.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.title}
                </option>
              ))}
            </select>
            <span className="text-xs text-muted-foreground">
              {tooLong
                ? t('desk.tooLong', 'Limit each version to 100,000 characters.')
                : (board && !cards.length) || (data && !data.boards.length)
                  ? t('desk.needCard', 'Create a card on the project board first.')
                  : t(
                      'desk.localResult',
                      'Only this text is saved on this Mac. It will not start a task.'
                    )}
            </span>
            <Button
              size="sm"
              data-save-result=""
              disabled={!card || !text.trim() || tooLong || busy}
              onClick={() => void save()}
            >
              {t('desk.saveToCard', 'Save to card')}
            </Button>
          </div>
        </>
      ) : card && current ? (
        <>
          <div className="flex items-center gap-2 border-b px-3 py-2">
            <Button
              size="sm"
              data-history=""
              variant={history ? 'secondary' : 'ghost'}
              aria-expanded={history}
              onClick={() => showHistory(!history)}
            >
              <History className="size-4" />
              {t('desk.history', 'Versions')} · {current}
            </Button>
            <ArtifactPill state={shown === current ? 'latest' : 'past'}>
              v{shown}
              <PillDot />
              {shown === current ? (
                t('desk.latest', 'Latest')
              ) : (
                <ArtifactPillButton main onClick={() => show(undefined)}>
                  {t('desk.latest', 'Latest')}
                </ArtifactPillButton>
              )}
            </ArtifactPill>
          </div>
          {history && <VersionList versions={revisions} shown={shown} onShow={show} />}
          <ResultDocument key={shown} text={revisions[shown - 1].text} />
        </>
      ) : (
        <div className="flex min-h-0 flex-1 flex-col overflow-auto p-2">
          {!results.length ? (
            <div className="m-auto flex max-w-64 flex-col items-center gap-3 text-center text-sm text-muted-foreground">
              <FileText className="size-6" />
              {!data
                ? t('desk.loading', 'Loading board…')
                : !cards.length
                  ? t('desk.needCard', 'Create a card on the project board first.')
                  : t('desk.noResults', 'Save a reply or a document on a card to see it here.')}
            </div>
          ) : (
            results.map((artifact) => (
              <ArtifactRow key={artifact.id} artifact={artifact} onOpen={() => open(artifact.id)} />
            ))
          )}
        </div>
      )}
    </aside>
  )
}
