import { useCallback, useEffect, useRef, useState } from 'react'
import { windowBridge } from '@/web/window-bridge'
export const lanes = ['todo', 'doing', 'review', 'done'] as const
export type Lane = (typeof lanes)[number]
export type Board = {
  id: string
  name: string
  cwd?: string
  agent?: string
  goal?: string
  lead?: string
}
export type Card = {
  id: string
  title: string
  body: string
  evidence?: string
  results?: { text: string; savedAt: string }[]
  agent?: string
  column: Lane
  order: number
  updatedAt: string
  error?: string
  lastReply?: string
  needsYou: boolean
  chat?: { status: string; paneId: string; agent?: string }
}
export type Snapshot = {
  boards: Board[]
  board?: Board
  cards: Card[]
  online: boolean
  projects: { id: string; root: string }[]
  problem?: string
}
export type Request = Record<string, unknown>
export const refOf = (card: Card) => ({ card: card.id, at: card.updatedAt })
export function useBoard(initial?: string) {
  const [data, setData] = useState<Snapshot>()
  const [error, fail] = useState('')
  const [busy, setBusy] = useState(false)
  const busyRef = useRef(false)
  const current = useRef<string | undefined>(initial)
  const stamp = useRef(0)
  const refresh = useCallback(async (id = current.current) => {
    if (busyRef.current) {
      return
    }
    const n = ++stamp.current
    try {
      const result = (await windowBridge()!.board!({ action: 'list', board: id })) as Snapshot
      if (n === stamp.current) {
        current.current = result.board?.id
        setData(result)
        fail('')
      }
    } catch (e) {
      if (n === stamp.current) {
        fail(String(e))
      }
    }
  }, [])
  useEffect(() => {
    const invalidate = () => {
      ++stamp.current
    }
    void refresh()
    const off = windowBridge()?.onBoardChanged?.(() => void refresh())
    const focus = () => void refresh()
    window.addEventListener('focus', focus)
    return () => {
      invalidate()
      off?.()
      window.removeEventListener('focus', focus)
    }
  }, [refresh])
  async function act(q: Request): Promise<boolean> {
    if (busyRef.current) {
      return false
    }
    busyRef.current = true
    setBusy(true)
    const n = ++stamp.current
    try {
      const result = (await windowBridge()!.board!({ board: current.current, ...q })) as Snapshot
      if (n !== stamp.current) {
        return false
      }
      current.current = result.board?.id
      setData(result)
      fail('')
      return true
    } catch (e) {
      if (n === stamp.current) {
        fail(String(e))
      }
      return false
    } finally {
      busyRef.current = false
      setBusy(false)
    }
  }
  return { data, error, busy, act, refresh }
}
