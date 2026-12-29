import { useCallback, useLayoutEffect, useRef, useState } from 'react'
import { RailPageScroll } from '@/components/rail-page/RailPage'
import { Badge } from '@/components/ui/badge'
import { Input } from '@/components/ui/input'
import { useTranslate } from '@/i18n/use-translate'
import { NextRoundPanel, canStartRound } from './NextRoundPanel'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { CandidateChanges, OpenCandidateChanges } from './open-candidate-changes'
import type { CandidateCard, TaskDetail } from './task-contract'
import { shortCommit } from './task-groups'
import { TaskComposer } from './TaskComposer'
import { taskStageText } from './TaskList'
import { TaskTimeline } from './TaskTimeline'

/** One task: what happened, oldest first, and what can be said or started now. */
export function TaskPane({ detail }: { detail: TaskDetail }): React.JSX.Element {
  const t = useTranslate()
  const scroller = useRef<HTMLDivElement>(null)
  const [selected, setSelected] = useState<string | null>(null)
  const [tab, setTab] = useState('timeline')
  const [query, setQuery] = useState('')
  const searchName = t('components.murcottTasks.judge.find', 'Search decisions in this task')
  const candidate = detail.cards.find(
    (card): card is CandidateCard => card.type === 'candidate' && card.cand === selected
  )
  const openChanges = useCallback((cand: string): void => {
    setSelected(cand)
    setTab('diff')
  }, [])
  useLayoutEffect(() => {
    // Opens at the top of the candidate that waits for the person, else at the newest card.
    const view = scroller.current
    if (!view) {
      return
    }
    const waiting = view.querySelector('[data-waiting-candidate]')
    view.scrollTop = waiting
      ? waiting.getBoundingClientRect().top - view.getBoundingClientRect().top
      : view.scrollHeight
  }, [])
  return (
    <section
      aria-label={detail.task.title}
      data-task-pane=""
      className="flex min-h-0 min-w-0 flex-1 flex-col"
    >
      <Tabs
        className="min-h-0 min-w-0 flex-1 gap-0"
        value={candidate ? tab : 'timeline'}
        onValueChange={setTab}
      >
        <header className="flex min-w-0 shrink-0 flex-wrap items-center gap-2 border-b border-border px-(--rail-page-gutter) py-2.5">
          <h2 className="min-w-0 truncate text-sm font-semibold">{detail.task.title}</h2>
          <Badge variant={detail.task.stage === 'accepted' ? 'success' : 'compactMuted'}>
            {taskStageText(t, detail.task.stage)}
          </Badge>
          {tab === 'timeline' ? (
            <Input
              type="search"
              className="ml-auto h-7 max-w-56 text-xs"
              aria-label={searchName}
              placeholder={searchName}
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === 'Escape') {
                  setQuery('')
                }
              }}
            />
          ) : null}
          {candidate ? (
            <TabsList size="segmented" className="ml-auto">
              <TabsTrigger value="timeline">
                {t('components.murcottTasks.changes.timeline', 'Timeline')}
              </TabsTrigger>
              <TabsTrigger value="diff">
                {t('components.murcottTasks.changes.tab', 'Changes · {{commit}}', {
                  commit: shortCommit(candidate.cand)
                })}
              </TabsTrigger>
            </TabsList>
          ) : null}
        </header>
        <TabsContent
          forceMount
          value="timeline"
          className="flex min-h-0 min-w-0 flex-col data-[state=inactive]:hidden"
        >
          <RailPageScroll
            ref={scroller}
            className="scrollbar-sleek min-h-0 flex-1 overflow-y-auto px-(--rail-page-gutter) py-4"
          >
            <div className="flex max-w-3xl min-w-0 flex-col gap-5">
              <OpenCandidateChanges.Provider value={openChanges}>
                <TaskTimeline detail={detail} query={query} />
              </OpenCandidateChanges.Provider>
              {canStartRound(detail) ? (
                <div hidden={!!query.trim()}>
                  <NextRoundPanel detail={detail} />
                </div>
              ) : null}
            </div>
          </RailPageScroll>
          <footer className="shrink-0 border-t border-border px-(--rail-page-gutter) py-3">
            <div className="max-w-3xl">
              <TaskComposer detail={detail} />
            </div>
          </footer>
        </TabsContent>
        {candidate ? (
          <TabsContent
            forceMount
            value="diff"
            className="scrollbar-sleek min-h-0 min-w-0 overflow-y-auto px-(--rail-page-gutter) py-4 data-[state=inactive]:hidden"
          >
            <CandidateChanges key={candidate.cand} task={detail.task.id} card={candidate} />
          </TabsContent>
        ) : null}
      </Tabs>
    </section>
  )
}
