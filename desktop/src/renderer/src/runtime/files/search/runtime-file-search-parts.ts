import type { SearchResult } from '../../../../../shared/file-search/code-search-types'

/** What a text search sends along to get its files as they are found; a host that does not know it answers once, as before. */
export function searchPartsRequest(
  onPart: ((part: SearchResult) => void) | undefined,
  signal: AbortSignal | undefined
): { params: { batches?: true }; options: { onInterim?: (result: unknown) => boolean } } {
  // Without a signal the request is a plain call, which has room for one answer only.
  if (!onPart || !signal) {
    return { params: {}, options: {} }
  }
  return {
    params: { batches: true },
    options: {
      onInterim: (result) => {
        const part = result as SearchResult | null
        if (part?.incomplete !== true) {
          return false
        }
        onPart(part)
        return true
      }
    }
  }
}
