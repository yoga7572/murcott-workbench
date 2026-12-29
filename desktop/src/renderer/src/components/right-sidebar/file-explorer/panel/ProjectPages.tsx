import { lazy, Suspense, useCallback, useEffect, useRef, useState } from 'react'
import { ChevronDown, ChevronRight, FileText, Folder } from 'lucide-react'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle
} from '@/components/ui/dialog'
import { useTranslate } from '@/i18n/use-translate'
import { THIS_COMPUTER_ENVIRONMENT_ID } from '@/lib/files/os-open/this-computer-host'
import { windowBridge, type ProjectPageId, type ProjectPagesReply } from '@/web/window-bridge'
import { FileExplorerFilesTreePane } from '../tree/FileExplorerFilesTreePane'

const ProjectPageBody = lazy(() => import('./ProjectPageBody'))

type TreeProps = React.ComponentProps<typeof FileExplorerFilesTreePane>
export function ProjectFilesTreePane(
  props: TreeProps & { tree: TreeProps['tree'] & { pagesProject: string | null } }
): React.JSX.Element {
  const project = props.tree.pagesProject
  return (
    <div className="flex h-full min-h-0 flex-col">
      {project && props.explorerView === 'files' ? (
        <ProjectPages key={project} project={project} />
      ) : null}
      <FileExplorerFilesTreePane {...props} />
    </div>
  )
}

/** The renderer knows the project and the page it wants. It never picks or sends a file path. */
export function ProjectPages({ project }: { project: string }): React.JSX.Element {
  const t = useTranslate()
  const labels: Record<ProjectPageId, string> = {
    goals: t('components.murcottTasks.pages.goals', 'Goals'),
    criteria: t('components.murcottTasks.pages.criteria', 'Acceptance criteria'),
    progress: t('components.murcottTasks.pages.progress', 'Progress'),
    index: t('components.murcottTasks.pages.index', 'Overview')
  }
  const choose = t('components.murcottTasks.pages.choose', 'Choose knowledge folder…')
  const readOnly = t('components.murcottTasks.pages.readOnly', 'Read only')
  const waiting = t('components.murcottTasks.pages.waiting', 'Loading…')
  const [state, setState] = useState<ProjectPagesReply | null>(null)
  const [expanded, setExpanded] = useState(false)
  const [busy, setBusy] = useState(false)
  const [selected, setSelected] = useState<ProjectPageId | null>(null)
  const request = useRef(0)
  const load = useCallback(
    async (action: 'state' | 'choose' | 'read' | 'forget', page?: ProjectPageId) => {
      const epoch = ++request.current
      setBusy(true)
      setSelected(null)
      try {
        const result = await windowBridge()?.projectPages?.({
          environmentId: THIS_COMPUTER_ENVIRONMENT_ID,
          project,
          action,
          ...(page ? { page } : {})
        })
        if (epoch !== request.current) {
          return
        }
        setState(result ?? { status: 'unavailable' })
        if (action === 'choose' || action === 'forget') {
          setExpanded(result?.status === 'ready')
        }
        if (page && result?.status === 'ready' && typeof result.text === 'string') {
          setSelected(page)
        }
      } catch {
        if (epoch === request.current) {
          setState({ status: 'unavailable' })
        }
      } finally {
        if (epoch === request.current) {
          setBusy(false)
        }
      }
    },
    [project]
  )
  useEffect(() => {
    void load('state')
    const invalidate = (): void => {
      request.current++
    }
    return invalidate
  }, [load])
  const ready = state?.status === 'ready' || state?.status === 'missing'
  const warning =
    state?.status === 'mismatch'
      ? t('components.murcottTasks.pages.mismatch', 'Choose the exact folder that .meta points to.')
      : state?.status === 'changed'
        ? t(
            'components.murcottTasks.pages.changed',
            'The project link or folder has changed. Choose the folder again.'
          )
        : state?.status === 'missing'
          ? t('components.murcottTasks.pages.missing', 'This page is no longer readable.')
          : state?.status === 'unavailable'
            ? t(
                'components.murcottTasks.pages.unavailable',
                'Project pages are unavailable. Check the .meta link.'
              )
            : null
  const caret = expanded ? <ChevronDown size={13} /> : <ChevronRight size={13} />
  const selectedFile = state?.pages?.find((page) => page.id === selected)?.file
  return (
    <div
      data-project-pages=""
      className="max-h-[55%] shrink-0 overflow-y-auto border-b border-border/60 px-1 py-0.5 text-xs"
    >
      <button
        type="button"
        disabled={busy}
        aria-expanded={ready ? expanded : undefined}
        onClick={() => {
          if (!ready) {
            void load('choose')
            return
          }
          if (!expanded) {
            void load('state')
          }
          setExpanded(!expanded)
        }}
        className="flex w-full min-w-0 items-center gap-1 rounded-sm px-1 py-1 text-left hover:bg-muted focus-visible:outline-ring"
      >
        {ready ? caret : <span className="w-[13px]" />}
        <Folder className="shrink-0" size={14} />
        <span>.meta</span>
        <span className="ml-auto truncate text-muted-foreground">
          {busy ? waiting : ready ? readOnly : choose}
        </span>
      </button>
      {warning ? (
        <p role="status" className="px-2 pb-1 text-muted-foreground">
          {warning}
        </p>
      ) : null}
      {ready && expanded ? (
        <div>
          {state.pages?.map((page) => (
            <button
              type="button"
              key={page.id}
              disabled={busy}
              onClick={() => void load('read', page.id)}
              className="flex w-full min-w-0 items-center gap-2 rounded-sm py-1 pr-2 pl-6 text-left hover:bg-muted"
            >
              <FileText size={13} className="shrink-0 text-muted-foreground" />
              <span className="shrink-0">{labels[page.id]}</span>
              <span className="truncate text-muted-foreground">{page.file}</span>
            </button>
          ))}
          {!state.pages?.length ? (
            <p className="px-2 text-muted-foreground">
              {t('components.murcottTasks.pages.empty', 'No project pages found.')}
            </p>
          ) : null}
        </div>
      ) : null}
      {(ready && expanded) || state?.status === 'changed' ? (
        <button
          type="button"
          disabled={busy}
          onClick={() => void load('forget')}
          className="px-6 py-1 text-muted-foreground hover:underline"
        >
          {t('components.murcottTasks.pages.forget', 'Forget this folder')}
        </button>
      ) : null}
      {selected && selectedFile && typeof state?.text === 'string' ? (
        <Dialog
          open
          onOpenChange={(open) => {
            if (!open) {
              setSelected(null)
              setState({ ...state, text: undefined })
            }
          }}
        >
          <DialogContent className="max-w-3xl sm:max-w-3xl">
            <DialogHeader>
              <DialogTitle>{labels[selected]}</DialogTitle>
              <DialogDescription>
                .meta/{selectedFile} · {readOnly}
              </DialogDescription>
            </DialogHeader>
            <div className="max-h-[68vh] min-w-0 overflow-auto pr-2">
              <Suspense fallback={waiting}>
                <ProjectPageBody text={state.text} />
              </Suspense>
            </div>
          </DialogContent>
        </Dialog>
      ) : null}
    </div>
  )
}
