/** One resolved hunk from a provider's edit result, carrying true file ranges. */
export type NativeChatEditPatchHunk = {
  oldStart: number
  oldLines: number
  newStart: number
  newLines: number
  /** Signed unified rows, as the provider emitted them. */
  lines: string[]
}

/** Provider-resolved file hunks: Claude attaches them to results; Codex resolves ranges in its patch before sending. */
export type NativeChatEditPatch = {
  filePath?: string
  hunks: NativeChatEditPatchHunk[]
  /** The edit made the file. */
  created?: boolean
  /** Lines were left out of `hunks`. */
  truncated?: boolean
  /** What the whole edit added and removed; set when lines were left out of `hunks`. */
  added?: number
  removed?: number
}

export function countEditPatchLines(hunks: readonly { lines: readonly unknown[] }[]): {
  added: number
  removed: number
} {
  let added = 0
  let removed = 0
  for (const { lines } of hunks) {
    for (const line of lines) {
      if (typeof line === 'string') {
        added += Number(line.startsWith('+'))
        removed += Number(line.startsWith('-'))
      }
    }
  }
  return { added, removed }
}

type PatchSide = 'added' | 'rest'

/** The side a line is counted on; a `\ No newline` note goes with the line before it. */
function patchSides(lines: readonly string[]): PatchSide[] {
  let side: PatchSide = 'rest'
  return lines.map((line) => {
    if (!line.startsWith('\\')) {
      side = line.startsWith('+') ? 'added' : 'rest'
    }
    return side
  })
}

/**
 * Cuts a patch to about `limit`. A rewritten file is every old line and then every new one, so each
 * side keeps its own beginning, and a side that needs less than half leaves the other the room.
 * A hunk with lines left out becomes one hunk per stretch that was kept, each at its true position.
 */
export function boundEditPatch(
  patch: NativeChatEditPatch,
  limit: number,
  lineCost: (line: string) => number = () => 1,
  hunkCost = 1
): NativeChatEditPatch {
  // What a side needs at most: each stretch of it may end up as a hunk of its own.
  const needs = { added: 0, rest: 0 }
  let total = 0
  for (const hunk of patch.hunks) {
    total += hunkCost
    const sides = patchSides(hunk.lines)
    for (const [index, line] of hunk.lines.entries()) {
      const side = sides[index]!
      const cost = lineCost(line)
      total += cost
      needs[side] += cost + (side === sides[index - 1] ? 0 : hunkCost)
    }
  }
  if (total <= limit) {
    return patch
  }
  const left = {
    added: Math.max(limit / 2, limit - needs.rest),
    rest: Math.max(limit / 2, limit - needs.added)
  }
  const hunks: NativeChatEditPatchHunk[] = []
  for (const hunk of patch.hunks) {
    const sides = patchSides(hunk.lines)
    const kept: NativeChatEditPatchHunk[] = []
    let open: NativeChatEditPatchHunk | null = null
    let oldAt = hunk.oldStart
    let newAt = hunk.newStart
    for (const [index, line] of hunk.lines.entries()) {
      const side = sides[index]!
      const cost = lineCost(line) + (open ? 0 : hunkCost)
      const note = line.startsWith('\\')
      const inOld = !note && !line.startsWith('+')
      const inNew = !note && !line.startsWith('-')
      if (cost <= left[side]) {
        left[side] -= cost
        if (!open) {
          open = { oldStart: oldAt, oldLines: 0, newStart: newAt, newLines: 0, lines: [] }
          kept.push(open)
        }
        open.lines.push(line)
        open.oldLines += Number(inOld)
        open.newLines += Number(inNew)
      } else {
        // Only the beginning of a side: a shorter line further down must not slip in.
        left[side] = 0
        open = null
      }
      oldAt += Number(inOld)
      newAt += Number(inNew)
    }
    hunks.push(
      ...(kept.length === 1 && kept[0]!.lines.length === hunk.lines.length ? [hunk] : kept)
    )
  }
  const counted = countEditPatchLines(patch.hunks)
  return {
    ...patch,
    hunks,
    truncated: true,
    added: patch.added ?? counted.added,
    removed: patch.removed ?? counted.removed
  }
}
