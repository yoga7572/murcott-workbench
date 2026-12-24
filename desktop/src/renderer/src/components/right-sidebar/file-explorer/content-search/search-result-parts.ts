import { RuntimeRpcDeadlineError } from '@/runtime/rpc/calls/abortable-runtime-environment-call'
import type { SearchResult } from '../../../../../../shared/file-search/code-search-types'

/** The whole result, with the files already on screen kept where they are and the others below them. */
function settled(shown: SearchResult, whole: SearchResult): SearchResult {
  const left = new Map(whole.files.map((file) => [file.filePath, file]))
  const kept = shown.files.flatMap(({ filePath }) => {
    const file = left.get(filePath)
    left.delete(filePath)
    return file ? [file] : []
  })
  return { ...whole, files: [...kept, ...left.values()] }
}

/**
 * Puts a running search on screen: `add` for each part the host finds, `settle` for the whole answer,
 * `keptAtDeadline` when that failed: if only the time was up, what was found stays, marked as not all there is.
 * A new part goes below what is there, so no row moves away from under the pointer.
 */
export function showSearchParts(
  /** Whether this search is still the one the person waits for. */
  isWanted: () => boolean,
  publish: (results: SearchResult) => void
): {
  add: (part: SearchResult) => void
  settle: (whole: SearchResult) => void
  /** False when it failed otherwise, or there was nothing to keep. */
  keptAtDeadline: (error: unknown) => boolean
} {
  let shown: SearchResult | null = null
  const show = (results: SearchResult): void => {
    if (isWanted()) {
      publish(results)
    }
  }
  return {
    add: (part) => {
      shown = {
        files: shown ? [...shown.files, ...part.files] : part.files,
        totalMatches: (shown?.totalMatches ?? 0) + part.totalMatches,
        truncated: false,
        incomplete: true
      }
      show(shown)
    },
    settle: (whole) => show(shown ? settled(shown, whole) : whole),
    keptAtDeadline: (error) => {
      if (!shown || !(error instanceof RuntimeRpcDeadlineError)) {
        return false
      }
      show({
        files: shown.files,
        totalMatches: shown.totalMatches,
        truncated: true,
        stoppedBy: 'time'
      })
      return true
    }
  }
}
