import {
  isThisComputerEnvironment,
  isThisComputerHost
} from '@/lib/files/os-open/this-computer-host'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../../shared/execution-host/execution-host'
import {
  getRemoteRuntimePtyEnvironmentId,
  getRemoteRuntimeTerminalHandle
} from '@/runtime/hosted-terminals/identity/remote-runtime-pty-owner'
import type { NativeChatPtySubmissionOutcome } from '../session/terminal/send/native-chat-pty-send-queue'
import {
  isNativeChatMemoryOnlyDraft,
  load,
  records,
  refusedScopes
} from './native-chat-composer-draft-memory'
import { nativeChatComposerDraftStorage } from './native-chat-composer-draft-storage'
import { updateNativeChatComposerDraft } from './native-chat-composer-draft-store'
import { nativeChatComposerDraftWriteSettled } from './native-chat-composer-draft-persistence'

const KEEP_MS = 24 * 60 * 60 * 1000
const MAX_TEXT_BYTES = 65536
const PANE = /^(?:web-terminal-)?[\da-f-]{36}:[\da-f-]{36}$/i
const DIGEST = /^[0-9a-f]{64}$/

export type NativeChatRecoveryScope = {
  workspaceId: string
  paneKey: string
  sessionId: string
  ptyId: string
}

export function nativeChatRecoveryScope(
  agent: string,
  paneKey: string,
  workspaceId?: string,
  sessionId?: string | null,
  ptyId?: string | null
): NativeChatRecoveryScope | null {
  // The local host allocates a new public terminal handle on every incarnation.
  if (
    agent !== 'claude' ||
    !workspaceId ||
    !PANE.test(paneKey) ||
    !sessionId ||
    !ptyId ||
    !isThisComputerEnvironment(getRemoteRuntimePtyEnvironmentId(ptyId)) ||
    !/^term_[\da-f-]{36}$/i.test(getRemoteRuntimeTerminalHandle(ptyId) ?? '')
  ) {
    return null
  }
  return { paneKey, workspaceId, sessionId, ptyId }
}

type Delivery = {
  workspace: string
  paneKey: string
  target: string
  id: string
  sentAt: number
  text: string
  delivery: 'rejected' | 'unconfirmed'
}
export type NativeChatRecoveredDelivery = Pick<Delivery, 'id' | 'text' | 'sentAt' | 'delivery'>

export function localDraftHost(host: string) {
  return host === LOCAL_EXECUTION_HOST_ID || isThisComputerHost(host)
}

// Only the original ordinary editor text. Never serialize a launch seed, quote, file or expanded paste.
function plainText(text: unknown): text is string {
  return (
    typeof text === 'string' &&
    text.trim() !== '' &&
    text.length <= MAX_TEXT_BYTES &&
    new TextEncoder().encode(text).length <= MAX_TEXT_BYTES &&
    !/[/\\\0]|murcott-paste:|-----BEGIN |(?:bearer|password|passwd|secret|credentials?|token|api[_ -]?key|authorization)\b|(?:sk|ghp|github_pat|xox[bpar])[-_]\w+|密码|密碼|密钥|金鑰|令牌|憑證|凭据/i.test(
      text
    )
  )
}

function savable(scope: NativeChatRecoveryScope, text: string): boolean {
  const draft = records.get(scope.paneKey)
  return (
    !!draft &&
    draft.text === text &&
    draft.unsavedText !== text &&
    (!draft.owner ||
      (draft.owner.workspaceId === scope.workspaceId &&
        localDraftHost(draft.owner.executionHostId))) &&
    !load.gaveUp &&
    !isNativeChatMemoryOnlyDraft(scope.paneKey) &&
    !refusedScopes.has(scope.paneKey) &&
    !draft.images.length &&
    !draft.pastedTextFiles &&
    !draft.skillOrigin &&
    !draft.targetSelection &&
    plainText(text)
  )
}

async function digest(input: string): Promise<string> {
  const bytes = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(input))
  return Array.from(new Uint8Array(bytes), (b) => b.toString(16).padStart(2, '0')).join('')
}

function valid(row: Partial<Delivery> | null, now: number): row is Delivery {
  return (
    !!row &&
    typeof row.sentAt === 'number' &&
    Number.isSafeInteger(row.sentAt) &&
    Object.keys(row).length === 7 &&
    now - row.sentAt < KEEP_MS &&
    typeof row.id === 'string' &&
    /^[\da-f-]{36}$/i.test(row.id) &&
    typeof row.workspace === 'string' &&
    DIGEST.test(row.workspace) &&
    typeof row.target === 'string' &&
    DIGEST.test(row.target) &&
    typeof row.paneKey === 'string' &&
    PANE.test(row.paneKey) &&
    (row.delivery === 'rejected' || row.delivery === 'unconfirmed') &&
    plainText(row.text)
  )
}

// Preserve order even when the scope hashes resolve out of order, including tab removal during a send.
let tail = Promise.resolve()
const tracking = new Set<string>()
const listeners = new Set<(scope: NativeChatRecoveryScope) => void>()

export function subscribeToNativeChatRecoveries(
  listener: (scope: NativeChatRecoveryScope) => void
) {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

function change(
  scope: NativeChatRecoveryScope | null,
  apply: (
    rows: Delivery[],
    identity: Pick<Delivery, 'workspace' | 'target' | 'paneKey'>
  ) => Delivery[],
  workspaceId = scope?.workspaceId
): Promise<Delivery[]> {
  const storage = nativeChatComposerDraftStorage()
  const operation = tail.then(async () => {
    const workspace = workspaceId ? await digest(workspaceId) : ''
    const target = scope ? await digest(JSON.stringify([scope.ptyId, scope.sessionId])) : ''
    const paneKey = scope?.paneKey ?? ''
    const matches = (r: Delivery) =>
      r.workspace === workspace && r.paneKey === paneKey && r.target === target
    let visible: Delivery[] = []
    await storage.updateDelivery?.((stored) => {
      const now = Date.now()
      const live: Delivery[] = Array.isArray(stored) ? stored.filter((r) => valid(r, now)) : []
      const selected = scope ? live.filter(matches) : live
      const next = apply(selected, { workspace, paneKey, target })
      if (scope) {
        visible = next.filter((row) => !tracking.has(row.id))
      }
      if (
        next.length === selected.length &&
        next.every((row, index) => row === selected[index]) &&
        live.length === (Array.isArray(stored) ? stored.length : 0)
      ) {
        return stored
      }
      const all = scope ? [...live.filter((r) => !matches(r)), ...next] : next
      if (all.length > 64) {
        return stored
      }
      return all.length ? all : null
    })
    return visible
  })
  tail = operation.then(
    () => {},
    () => {}
  )
  return operation
}

export async function readNativeChatRecoveries(scope: NativeChatRecoveryScope) {
  const rows = await change(scope, (current) => current)
  return rows.map(({ id, text, sentAt, delivery }) => ({ id, text, sentAt, delivery }))
}

export function discardNativeChatRecovery(scope: NativeChatRecoveryScope, id: string) {
  return change(scope, (rows) => rows.filter((row) => row.id !== id))
}

export async function removeNativeChatRecoveries(
  owner: { tabId: string } | { workspaceId: string } | { paneKey: string }
) {
  if ('paneKey' in owner && !PANE.test(owner.paneKey)) {
    return
  }
  await change(
    null,
    (rows, { workspace }) =>
      rows.filter((row) =>
        'tabId' in owner
          ? !row.paneKey.startsWith(`${owner.tabId}:`)
          : 'paneKey' in owner
            ? row.paneKey !== owner.paneKey
            : row.workspace !== workspace
      ),
    'workspaceId' in owner ? owner.workspaceId : undefined
  )
}

export async function trackNativeChatRecovery(
  scope: NativeChatRecoveryScope,
  id: string,
  text: string,
  outcome: Promise<NativeChatPtySubmissionOutcome>
): Promise<void> {
  if (!savable(scope, text)) {
    return
  }
  const sentAt = Date.now()
  const receipt = outcome.catch(() => 'uncertain' as const)
  tracking.add(id)
  try {
    await change(scope, (rows, owner) => {
      if (rows.length >= 8 || rows.some((row) => row.id === id)) {
        return rows
      }
      return [...rows, { ...owner, id, text, sentAt, delivery: 'unconfirmed' }]
    })
    // Acknowledged body and Enter at the terminal. This says nothing about a model reading either.
    const result = await receipt
    if (result === 'submitted') {
      await discardNativeChatRecovery(scope, id)
    } else if (result === 'not-submitted') {
      await change(scope, (rows) =>
        rows.map((row) => (row.id === id ? { ...row, delivery: 'rejected' } : row))
      )
    }
  } finally {
    tracking.delete(id)
    for (const listener of listeners) {
      listener(scope)
    }
  }
}

export function canEditNativeChatRecovery(paneKey: string) {
  return load.hydrated && !load.gaveUp && !records.has(paneKey)
}

export async function editNativeChatRecovery(
  scope: NativeChatRecoveryScope,
  id: string,
  current: () => boolean
) {
  const entry = (await readNativeChatRecoveries(scope)).find((row) => row.id === id)
  if (entry?.delivery !== 'rejected' || !current() || !canEditNativeChatRecovery(scope.paneKey)) {
    return false
  }
  updateNativeChatComposerDraft(scope.paneKey, { text: entry.text }, 'immediate')
  if (!(await nativeChatComposerDraftWriteSettled(scope.paneKey))) {
    return false
  }
  await discardNativeChatRecovery(scope, id)
  return true
}
