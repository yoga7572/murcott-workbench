import { defineMethod, defineStreamingMethod, type RpcContext } from '../core'
import { rpcCallerOperationKey } from '../callers/rpc-caller-identity'
import type { MurcottServerSignIn } from '../../../murcott-profiles/murcott-server-sign-in'
import { resolveMurcottServerSignIn } from '../../../murcott-profiles/murcott-server-sign-in-slot'
import {
  MurcottAccountSelectOrgParams,
  MurcottAccountSignInCompleteParams,
  MurcottAccountSignInFlowParams,
  MurcottAccountSignInStartParams,
  MurcottAccountSignInWaitParams,
  MurcottAccountUnsubscribeParams
} from '../../../../shared/rpc-contract/murcott-account-params'

// Per-process counter: same-millisecond subscriptions must not evict each other's cleanup.
let subscriptionSeq = 0

async function server(): Promise<MurcottServerSignIn> {
  const installed = await resolveMurcottServerSignIn()
  if (!installed) {
    throw new Error('Signing in to Murcott is not available on this host. Update Murcott on it.')
  }
  return installed
}

function flowOwner({ caller }: Pick<RpcContext, 'caller'>): string {
  if (!caller) {
    throw new Error('This client cannot sign this host in.')
  }
  return rpcCallerOperationKey(caller)
}

// `workspace`: anyone who can run commands here could run the sign-in in a terminal anyway.
export const MURCOTT_ACCOUNT_METHODS = [
  defineMethod({
    name: 'murcottAccount.status',
    permission: 'workspace',
    share: 'not-shared',
    params: null,
    handler: async () => (await server()).status()
  }),
  defineMethod({
    name: 'murcottAccount.signIn.start',
    permission: 'workspace',
    share: 'not-shared',
    params: MurcottAccountSignInStartParams,
    handler: async ({ switchAccount, approveInBrowser }, ctx) =>
      (await server()).startSignIn(flowOwner(ctx), switchAccount ? 'switch-account' : 'sign-in', {
        approveInBrowser
      })
  }),
  defineMethod({
    name: 'murcottAccount.signIn.wait',
    permission: 'workspace',
    share: 'not-shared',
    params: MurcottAccountSignInWaitParams,
    handler: async ({ flowId, afterRevision }, ctx) =>
      (await server()).waitSignIn(flowOwner(ctx), flowId, afterRevision, ctx.signal)
  }),
  defineMethod({
    name: 'murcottAccount.signIn.complete',
    permission: 'workspace',
    share: 'not-shared',
    params: MurcottAccountSignInCompleteParams,
    handler: async ({ flowId, code, state, redirectUri }, ctx) =>
      (await server()).completeSignIn(flowOwner(ctx), flowId, { code, state, redirectUri })
  }),
  defineMethod({
    name: 'murcottAccount.signIn.cancel',
    permission: 'workspace',
    share: 'not-shared',
    params: MurcottAccountSignInFlowParams,
    handler: async ({ flowId }, ctx) => (await server()).cancelSignIn(flowOwner(ctx), flowId)
  }),
  defineMethod({
    name: 'murcottAccount.selectOrg',
    permission: 'workspace',
    share: 'not-shared',
    params: MurcottAccountSelectOrgParams,
    handler: async ({ orgId }) => (await server()).selectOrg(orgId)
  }),
  defineMethod({
    name: 'murcottAccount.signOut',
    permission: 'workspace',
    share: 'not-shared',
    params: null,
    handler: async () => (await server()).signOut()
  }),
  defineStreamingMethod({
    name: 'murcottAccount.subscribe',
    permission: 'workspace',
    share: 'not-shared',
    params: null,
    handler: async (_params, { runtime, connectionId }, emit) => {
      const account = await server()
      await new Promise<void>((resolve) => {
        const unsubscribe = account.onChanged((status) => emit({ type: 'status', status }))
        const subscriptionId = `murcott-account-${connectionId ?? 'inproc'}-${++subscriptionSeq}`
        runtime.registerSubscriptionCleanup(
          subscriptionId,
          () => {
            unsubscribe()
            emit({ type: 'end' })
            resolve()
          },
          connectionId
        )
        emit({ type: 'ready', subscriptionId, status: account.status() })
      })
    }
  }),
  defineMethod({
    name: 'murcottAccount.unsubscribe',
    permission: 'workspace',
    share: 'not-shared',
    params: MurcottAccountUnsubscribeParams,
    handler: async ({ subscriptionId }, { runtime }) => {
      runtime.cleanupSubscription(subscriptionId)
      return { unsubscribed: true }
    }
  })
]
