const MURCOTT_JOURNAL_SESSION_MARKER = '#murcott-journal:'

export function buildMurcottJournalSessionPath(dbPath: string, murcottSessionId: string): string {
  return `${dbPath}${MURCOTT_JOURNAL_SESSION_MARKER}${murcottSessionId}`
}

export function splitMurcottJournalSessionPath(
  filePath: string
): { dbPath: string; murcottSessionId: string } | null {
  const index = filePath.lastIndexOf(MURCOTT_JOURNAL_SESSION_MARKER)
  if (index <= 0) {
    return null
  }
  const dbPath = filePath.slice(0, index)
  const murcottSessionId = filePath.slice(index + MURCOTT_JOURNAL_SESSION_MARKER.length)
  if (
    !murcottSessionId ||
    murcottSessionId.includes('/') ||
    murcottSessionId.includes('\\') ||
    murcottSessionId.includes('#')
  ) {
    return null
  }
  return { dbPath, murcottSessionId }
}

export function isMurcottJournalSessionPath(filePath: string): boolean {
  return splitMurcottJournalSessionPath(filePath) !== null
}
