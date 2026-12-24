import { toast } from 'sonner'

/** The host did not do what the person asked for. Say so, with its reason: these actions have no other sign of failure. */
export function reportHostActionFailure(title: string, error: unknown): void {
  const message = error instanceof Error ? error.message : String(error ?? '')
  console.warn(`[web-runtime-session] ${title}`, message)
  // One id per action: a rename is sent twice (by terminal and by tab), and both may be refused.
  toast.error(title, {
    id: `host-action:${title}`,
    ...(message && message !== title ? { description: message } : {})
  })
}
