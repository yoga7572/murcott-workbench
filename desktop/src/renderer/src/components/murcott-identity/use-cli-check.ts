import { useCallback, useEffect, useRef, useState } from 'react'
import { localResponseSources } from '@/web/runtime/client/local-response-sources'

export type CliCheck =
  | { kind: 'checking' }
  /** The host's answer was a stand-in, or none came: nothing is known about this machine. */
  | { kind: 'unavailable' }
  | { kind: 'answered'; found: readonly string[] }

async function askHost(again: boolean): Promise<CliCheck> {
  const { preflight } = window.api
  const method = again ? 'preflight.refreshAgents' : 'preflight.detectAgents'
  const found = again ? (await preflight.refreshAgents()).agents : await preflight.detectAgents()
  // An empty list also comes back when the host could not look, so its source decides.
  const source = localResponseSources().find((entry) => entry.method === method)?.latest
  return source === 'real' ? { kind: 'answered', found } : { kind: 'unavailable' }
}

/** Which CLIs the host found. It only looks their names up in the person's shell; none is started. */
export function useCliCheck(): { check: CliCheck; checkAgain: () => void } {
  const [check, setCheck] = useState<CliCheck>({ kind: 'checking' })
  const latest = useRef(0)
  const run = useCallback((again: boolean) => {
    const turn = ++latest.current
    askHost(again)
      .catch((): CliCheck => ({ kind: 'unavailable' }))
      .then((next) => {
        if (turn === latest.current) {
          setCheck(next)
        }
      })
  }, [])
  useEffect(() => {
    run(false)
    return () => {
      latest.current += 1
    }
  }, [run])
  const checkAgain = useCallback(() => {
    setCheck({ kind: 'checking' })
    run(true)
  }, [run])
  return { check, checkAgain }
}
