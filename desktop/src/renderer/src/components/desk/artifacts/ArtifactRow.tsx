// Adapted from krl-gr/upcomputer @ c9b87f679c9eb75456a23079f47e33cafdd9ef6b
// packages/tasks-web/src/artifacts/ui. MIT, see desktop/resources/licenses/upcomputer-MIT.txt.
import { FileTextIcon, ShapesIcon } from 'lucide-react'
import type { Card } from '../use-board'

export function ArtifactKindIcon(props: {
  readonly kind: 'markdown' | 'page'
  readonly className?: string
}) {
  return props.kind === 'markdown' ? (
    <FileTextIcon aria-hidden className={props.className} />
  ) : (
    <ShapesIcon aria-hidden className={props.className} />
  )
}

export function ArtifactVersionBadge(props: {
  readonly artifact: { kind: 'markdown'; currentVersion: number }
}) {
  return (
    <span className="inline-flex h-6 shrink-0 items-center gap-1 rounded-md border border-border px-1.5 text-xs text-muted-foreground tabular-nums">
      <ArtifactKindIcon kind={props.artifact.kind} className="size-3 opacity-80" />v
      {props.artifact.currentVersion}
    </span>
  )
}

export function ArtifactRow(props: { artifact: Card; onOpen: () => void }) {
  const { artifact } = props
  const latest = artifact.results?.at(-1)
  if (!latest) {
    return null
  }
  return (
    <button
      type="button"
      className="grid w-full cursor-pointer grid-cols-[auto_minmax(0,1fr)_auto] items-center gap-x-2.5 rounded-lg p-2 text-left hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring"
      data-artifact-row={artifact.id}
      onClick={props.onOpen}
    >
      <FileTextIcon aria-hidden className="size-4 text-muted-foreground" />
      <span className="min-w-0 self-center">
        <span className="line-clamp-2 break-words text-sm font-medium">{artifact.title}</span>
        <time
          dateTime={latest.savedAt}
          className="mt-0.5 flex min-w-0 items-center gap-1.5 text-xs leading-4 text-muted-foreground"
        >
          {new Date(latest.savedAt).toLocaleString()}
        </time>
      </span>
      <ArtifactVersionBadge
        artifact={{ kind: 'markdown', currentVersion: artifact.results?.length ?? 0 }}
      />
    </button>
  )
}
