export type SearchMatch = {
  line: number
  column: number
  matchLength: number
  lineContent: string
  displayColumn?: number
  displayMatchLength?: number
}

export type SearchFileResult = {
  filePath: string
  relativePath: string
  matches: SearchMatch[]
  matchCount?: number
}

export type SearchResult = {
  files: SearchFileResult[]
  totalMatches: number
  truncated: boolean
  /** Why it is `truncated`: as many as are shown, the time, or a part that could not be searched. */
  stoppedBy?: 'limit' | 'time' | 'part'
  /** The host is still looking: these are the files found so far, or since the last part. */
  incomplete?: true
}

export type SearchLane = 'sidebar' | 'navigation' | 'quick-open'

export type SearchOptions = {
  query: string
  rootPath: string
  caseSensitive?: boolean
  wholeWord?: boolean
  useRegex?: boolean
  includePattern?: string
  excludePattern?: string
  maxResults?: number
  /** Isolates concurrent callers so editor navigation does not cancel sidebar text searches. */
  searchLane?: SearchLane
}
