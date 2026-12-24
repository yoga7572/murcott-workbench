import { describe, expect, it } from 'vitest'
import type { MurcottdTerminalCensus } from '../../../shared/remote-runtime/murcottd-lifecycle/murcottd-terminal-census'
import { MURCOTTD_UPDATE_TERMINALS_RUNNING_CODE } from '../../../shared/remote-runtime/murcottd-lifecycle/murcottd-managed-runtime'
import { emptyMurcottdActivationRecord } from '../../managed-server/activation/murcottd-activation-record'
import { CURRENT_MURCOTTD_DAEMON_PROTOCOL } from '../../managed-server/activation/murcottd-daemon-protocol-crossing'
import { planMurcottdUpdate } from '../../managed-server/activation/murcottd-update-plan'
import { planMurcottdUpdateForIntent } from '../../managed-server/lifecycle/murcottd-managed-update-decision'
import { wslHostConnectOptions } from '../host-lifecycle/wsl-host-connect-request'
import { wslMurcottdDeferredUpdate, wslMurcottdDeployForce } from './wsl-murcottd-update-admission'

const record = { ...emptyMurcottdActivationRecord(), active: 'v1' }

function liveCensus(chatSessions: number | undefined): MurcottdTerminalCensus {
  return {
    liveSessions: 3,
    startedSinceActivation: 0,
    daemonProtocolVersion: CURRENT_MURCOTTD_DAEMON_PROTOCOL.protocolVersion,
    inProcessSessions: 0,
    ...(chatSessions === undefined ? {} : { chatSessions })
  }
}

function plan(census: MurcottdTerminalCensus, force: ReturnType<typeof wslMurcottdDeployForce>) {
  return planMurcottdUpdate({
    record,
    candidateVersion: 'v2',
    census,
    candidateDaemonProtocol: CURRENT_MURCOTTD_DAEMON_PROTOCOL,
    ...(force === undefined ? {} : { force })
  })
}

// "Update now (terminals keep running)" is an Update that passes counted live terminals.
const request = wslHostConnectOptions({
  intent: 'update',
  pastLiveTerminals: { incumbentVersion: 'v1' }
})
const keepTerminals = wslMurcottdDeployForce(
  request.intent === 'update' ? 'update' : 'connect',
  request.pastLiveTerminals
)

describe('Update now (terminals keep running) on a WSL host', () => {
  it('passes counted live terminals, which survive on their daemon', () => {
    expect(keepTerminals).toBe('live-terminals')
    expect(plan(liveCensus(0), keepTerminals)).toMatchObject({ action: 'proceed' })
  })

  it('holds while chats run, since the restart would end their turns', () => {
    expect(plan(liveCensus(2), keepTerminals)).toMatchObject({
      action: 'defer',
      code: 'murcottd_update_chats_running'
    })
    // So the row offers no keep-terminals button while chats run either.
    expect(plan(liveCensus(2), undefined)).toMatchObject({ code: 'murcottd_update_chats_running' })
    expect(plan(liveCensus(0), undefined)).toMatchObject({
      code: MURCOTTD_UPDATE_TERMINALS_RUNNING_CODE
    })
  })

  it('holds when the server never counted its chats, unless full force accepts ending them', () => {
    // Servers from before chat counts omit the field; a count that failed reports null.
    for (const unknown of [liveCensus(undefined), { ...liveCensus(0), chatSessions: null }]) {
      expect(plan(unknown, keepTerminals)).toMatchObject({
        action: 'defer',
        code: 'murcottd_update_chats_uncounted'
      })
      expect(plan(unknown, true)).toMatchObject({ action: 'proceed' })
    }
    // Plain Update reports the same hold, so no row offers passing terminals that loops back here.
    expect(plan(liveCensus(undefined), undefined)).toMatchObject({
      action: 'defer',
      code: 'murcottd_update_chats_uncounted'
    })
  })

  it('keeps Update admission, so a newer Murcott host still refuses it', () => {
    // Even a request naming Force rides on Update once it passes live terminals.
    const forced = wslHostConnectOptions({
      intent: 'force',
      pastLiveTerminals: { incumbentVersion: 'v1' }
    })
    expect(forced.intent).toBe('update')
    const newerHost = { ...record, activeAppVersion: '2.0.0' }
    expect(
      planMurcottdUpdateForIntent('update', {
        record: newerHost,
        candidateVersion: 'v2',
        appVersion: '1.0.0',
        failedBefore: false
      })
    ).toEqual({ action: 'skip', reason: 'host-newer' })
  })

  it('keeps the confirmed uncounted Update anyway and plain Force levels', () => {
    const uncounted = wslHostConnectOptions({
      pastLiveTerminals: { incumbentVersion: 'v1', uncounted: true }
    }).pastLiveTerminals
    expect(wslMurcottdDeployForce('update', uncounted)).toBe(true)
    expect(wslMurcottdDeployForce('force', undefined)).toBe('live-terminals')
    expect(wslMurcottdDeployForce('update', undefined)).toBeUndefined()
  })

  it('marks only a deferral whose census counted zero chats as safe to pass', async () => {
    const deployed = {
      code: MURCOTTD_UPDATE_TERMINALS_RUNNING_CODE,
      reason: 'r',
      fullVersion: 'v2'
    }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the slot is read only for a policy refusal
    const slot = {} as never
    const defer = (census: MurcottdTerminalCensus | undefined) =>
      wslMurcottdDeferredUpdate(slot, deployed, '1.0.0', { version: 'v1', census })
    expect(await defer(liveCensus(0))).toMatchObject({ countedNoChats: true, forceable: true })
    expect(await defer(liveCensus(undefined))).not.toHaveProperty('countedNoChats')
    expect(await defer({ ...liveCensus(0), chatSessions: null })).not.toHaveProperty(
      'countedNoChats'
    )
    expect(await defer(undefined)).not.toHaveProperty('countedNoChats')
  })

  // The row offers Update anyway with stopped-server copy only when the census proved the server stopped (#52171).
  it('marks a deferral over a stopped incumbent', async () => {
    const deployed = {
      code: 'murcottd_update_terminal_census_unavailable',
      reason: 'r',
      fullVersion: 'v2',
      forceable: true as const
    }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the slot is read only for a policy refusal
    const slot = {} as never
    const stopped: MurcottdTerminalCensus = {
      liveSessions: null,
      startedSinceActivation: null,
      daemonProtocolVersion: null,
      inProcessSessions: 0,
      incumbentStopped: true
    }
    const defer = (census: MurcottdTerminalCensus) =>
      wslMurcottdDeferredUpdate(slot, deployed, '1.0.0', { version: 'v1', census })
    expect(await defer(stopped)).toMatchObject({ incumbentStopped: true, forceable: true })
    expect(await defer({ ...stopped, incumbentStopped: undefined })).not.toHaveProperty(
      'incumbentStopped'
    )
  })

  // The row's Update anyway over a stopped server sends no uncounted flag (#52171 follow-up).
  it('passes a still-stopped server, but keeps every hold on one alive again at confirm', () => {
    const force = wslMurcottdDeployForce(
      'update',
      wslHostConnectOptions({ pastLiveTerminals: { incumbentVersion: 'v1' } }).pastLiveTerminals
    )
    const stopped: MurcottdTerminalCensus = {
      liveSessions: null,
      startedSinceActivation: null,
      daemonProtocolVersion: null,
      inProcessSessions: 0,
      incumbentStopped: true
    }
    const attachable = [CURRENT_MURCOTTD_DAEMON_PROTOCOL.protocolVersion]
    expect(
      planMurcottdUpdate({
        record,
        candidateVersion: 'v2',
        census: stopped,
        candidateDaemonProtocol: CURRENT_MURCOTTD_DAEMON_PROTOCOL,
        hostDaemonProtocols: attachable,
        ...(force === undefined ? {} : { force })
      })
    ).toMatchObject({ action: 'proceed', preservesLiveDaemon: true })
    // Alive again: its in-process terminals and running chats still hold the update.
    expect(plan({ ...liveCensus(0), inProcessSessions: 2 }, force)).toMatchObject({
      action: 'defer',
      code: 'murcottd_update_ends_in_process_terminals'
    })
    expect(plan(liveCensus(2), force)).toMatchObject({ action: 'defer' })
  })
})
