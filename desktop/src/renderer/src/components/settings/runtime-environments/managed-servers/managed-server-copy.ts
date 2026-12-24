import {
  MURCOTTD_UPDATE_CHATS_RUNNING_CODE,
  MURCOTTD_UPDATE_CHATS_UNCOUNTED_CODE,
  type MurcottdManagedPendingMigrationRow,
  type MurcottdManagedRuntimeStatus
} from '../../../../../../shared/remote-runtime/murcottd-lifecycle/murcottd-managed-runtime'
import { countMurcottdTerminals } from '../../../../../../shared/remote-runtime/murcottd-lifecycle/murcottd-terminal-census'
import type { MurcottdMigrationBlocker } from '../../../../../../shared/murcottd-migration/murcottd-migration-preflight'
import { translate } from '@/i18n/i18n'
import type { Translate } from '@/i18n/use-translate'
import {
  MURCOTTD_HOST_NEWER_DEFERRAL_CODE,
  MURCOTTD_UPDATE_WSL_MOVE_RUNNING_CODE
} from '../../../../../../shared/remote-runtime/wsl-hosts/wsl-host-types'
import { dependencyKindLabel } from './managed-server-dependency-kinds'

export function migrationPhaseLabel(
  phase: MurcottdManagedPendingMigrationRow['phase'],
  t: Translate = translate
): string {
  switch (phase) {
    case 'source-fenced':
      return t('auto.components.settings.managedServers.phase.fenced', 'Host locked')
    case 'destination-staged':
      return t('auto.components.settings.managedServers.phase.staged', 'Copy staged')
    case 'destination-committed':
      return t('auto.components.settings.managedServers.phase.committed', 'Copy committed')
    case 'source-retired':
      return t('auto.components.settings.managedServers.phase.retired', 'Finished')
  }
}

export function recoveryLabel(
  recovery: NonNullable<MurcottdManagedRuntimeStatus['recovery']>,
  t: Translate = translate
): string {
  switch (recovery.operation) {
    case 'activate':
      return t(
        'auto.components.settings.managedServers.recovery.activate',
        'An update was interrupted'
      )
    case 'rollback':
      return t(
        'auto.components.settings.managedServers.recovery.rollback',
        'A rollback was interrupted'
      )
    case 'decommission':
      return t(
        'auto.components.settings.managedServers.recovery.decommission',
        'A stop was interrupted'
      )
  }
}

/** `null` counts are unknown, never zero: the server did not answer. */
export function terminalCensusLabel(
  terminals: MurcottdManagedRuntimeStatus['terminals'],
  t: Translate = translate
): string {
  const count = countMurcottdTerminals(terminals)
  if (count === null) {
    return t(
      'auto.components.settings.managedServers.terminals.unknown',
      'Running terminals: unknown'
    )
  }
  return t(
    'auto.components.settings.managedServers.terminals.count',
    'Running terminals: {{count}}',
    { count }
  )
}

/** Copy for Update anyway; it states only what the forced update was verified to keep. */
export function forceUpdateMessage(
  t: Translate = translate,
  held: { uncounted?: true; liveTerminals?: number } = {}
): string {
  if (held.uncounted) {
    return uncountedForceUpdateMessage(t)
  }
  if (held.liveTerminals !== undefined) {
    return t('localBuild.liveTerminals', '{{count}} live terminals will reconnect after restart.', {
      count: held.liveTerminals,
      defaultValue_one: '{{count}} live terminal will reconnect after restart.'
    })
  }
  return t(
    'auto.components.settings.managedServers.row.forceUpdate',
    'Terminals keep running and reconnect after the server restarts.'
  )
}

/** Copy for forcing past a terminal count nobody answered: in-process terminals end with the restart. */
export function uncountedForceUpdateMessage(t: Translate = translate): string {
  return t(
    'auto.components.settings.managedServers.row.forceUpdateUncounted',
    'Murcott couldn’t count the terminals on this host. The update goes ahead only if no terminal daemon is running there, and any terminals Murcott’s server runs itself will end.'
  )
}

export function conversionBlockerLabel(blocker: MurcottdMigrationBlocker): string {
  switch (blocker.code) {
    case 'murcottd_migration_target_not_found':
      return translate(
        'auto.components.settings.managedServers.blocker.notFound',
        'The SSH host is gone.'
      )
    case 'murcottd_migration_target_owned':
    case 'murcottd_migration_owner_unrecorded':
      return translate(
        'auto.components.settings.managedServers.blocker.owned',
        'Murcott already runs on this SSH host.'
      )
    case 'murcottd_migration_direct_ssh_repositories':
    case 'murcottd_migration_direct_ssh_folder_workspaces':
      return translate(
        'auto.components.settings.managedServers.blocker.catalog',
        'Projects on this host cannot move yet.'
      )
    case 'murcottd_migration_direct_ssh_terminal_leases':
      return translate(
        'auto.components.settings.managedServers.blocker.terminals',
        'Terminals on this host are still running ({{count}}). Close them first.',
        { count: blocker.terminalLeases.length }
      )
    case 'murcottd_migration_saved_port_forwards':
      return translate(
        'auto.components.settings.managedServers.blocker.portForwards',
        'Saved port forwards stay with the SSH host.'
      )
    case 'murcottd_migration_dependent_state':
      return translate(
        'auto.components.settings.managedServers.blocker.dependents',
        'State that cannot move yet: {{kinds}}.',
        {
          kinds: blocker.dependencies
            .map((dependency) => `${dependencyKindLabel(dependency.kind)} (${dependency.count})`)
            .join(', ')
        }
      )
    case 'murcottd_migration_dependency_unverifiable':
      return translate(
        'auto.components.settings.managedServers.blocker.unverifiable',
        'Murcott could not read its saved {{sources}}, so it cannot tell what would move.',
        { sources: blocker.sources.map(dependencyKindLabel).join(', ') }
      )
  }
}

// Main's refusal codes, grouped by what the user does next; its English `reason` never reaches UI.
const LIVE_TERMINAL_CODES = new Set([
  'murcottd_initial_runtime_live',
  'murcottd_update_strands_live_terminals',
  'murcottd_update_terminals_running',
  'murcottd_update_ends_in_process_terminals',
  'murcottd_rollback_orphans_live_terminals',
  'murcottd_rollback_strands_live_terminals',
  'murcottd_recovery_orphans_live_terminals',
  'murcottd_stop_still_running'
])
const UNVERIFIABLE_CODES = new Set([
  'murcottd_initial_runtime_unverifiable',
  'murcottd_update_terminal_census_unavailable',
  'murcottd_update_daemon_protocol_unverifiable',
  'murcottd_incumbent_identity_unverifiable',
  'murcottd_candidate_preflight_unanswered',
  'murcottd_rollback_active_identity_unverifiable',
  'murcottd_rollback_census_unavailable',
  'murcottd_rollback_daemon_protocol_unverifiable',
  'murcottd_rollback_snapshot_unverifiable',
  'murcottd_recovery_census_required',
  'murcottd_recovery_unverifiable',
  'murcottd_stop_cancel_unverifiable'
])
const MIGRATION_CODES = new Set([
  'murcottd_rollback_migration_in_progress',
  'murcottd_rollback_crosses_migration'
])

export function managedServerOutcomeLabel(
  result: {
    outcome: string
    code?: string
    verdict?: string
  },
  t: Translate = translate
): string {
  const code = result.code ?? ''
  if (code === 'murcottd_stop_active_environment') {
    return t(
      'auto.components.settings.managedServers.outcome.defaultServerRowMenu',
      'Not done: this server is the default host for new projects. Change the default from a server’s ⋯ menu before stopping it.'
    )
  }
  // Checked before verdicts: Stop reports a held host as unverifiable.
  if (code === 'murcottd_activation_recovery_required') {
    return t(
      'auto.components.settings.managedServers.outcome.recoveryRequired',
      'Not done: an interrupted update or stop holds this host. Use Recover or Cancel stop if Murcott offers it, then try again.'
    )
  }
  if (code === 'murcottd_snapshot_space_insufficient') {
    return t(
      'auto.components.settings.managedServers.outcome.snapshotSpace',
      'Not done: this host has no room for the copy Murcott takes before updating. Free space on the host, then try again.'
    )
  }
  if (code === 'murcottd_activation_policy_refused') {
    return t(
      'auto.components.settings.managedServers.outcome.policyRefused',
      'Not done: Murcott won’t activate this build on this host. Check the host and update again, or update Murcott first if a newer Murcott last ran it.'
    )
  }
  if (code === MURCOTTD_HOST_NEWER_DEFERRAL_CODE) {
    return t(
      'auto.components.settings.managedServers.outcome.hostNewer',
      'Not done: a newer Murcott last ran this host’s server. Update Murcott, then try again.'
    )
  }
  if (code === 'murcottd_candidate_preflight_failed') {
    return t(
      'auto.components.settings.managedServers.outcome.preflightFailed',
      'Not done: the new Murcott server failed its startup check on this host, so Murcott left the host as it was.'
    )
  }
  if (code === MURCOTTD_UPDATE_CHATS_RUNNING_CODE) {
    return t(
      'auto.components.settings.managedServers.outcome.chatsRunning',
      'Not done yet: chats are running on this host. Update when they finish.'
    )
  }
  if (code === MURCOTTD_UPDATE_CHATS_UNCOUNTED_CODE) {
    return t(
      'auto.components.settings.managedServers.outcome.chatsUncounted',
      'Not done yet: this host’s server can’t say whether chats are running, and updating would end them. Update when the host is idle.'
    )
  }
  if (result.verdict === 'live' || LIVE_TERMINAL_CODES.has(code)) {
    return t(
      'auto.components.settings.managedServers.outcome.live',
      'Not done: terminals or kept chats on this server are still active. Close them and try again.'
    )
  }
  if (result.verdict === 'unverifiable' || UNVERIFIABLE_CODES.has(code)) {
    return t(
      'auto.components.settings.managedServers.outcome.unverifiable',
      'Not done: Murcott couldn’t confirm what is running on this server. Try again when the host is reachable.'
    )
  }
  if (code === MURCOTTD_UPDATE_WSL_MOVE_RUNNING_CODE) {
    return t(
      'auto.components.settings.managedServers.outcome.wslMoveRunning',
      'Not done: a project is moving onto this server. Murcott updates it once the move finishes.'
    )
  }
  if (MIGRATION_CODES.has(code)) {
    return t(
      'auto.components.settings.managedServers.outcome.migration',
      'Not done: a move onto this server is unfinished. Resume it first.'
    )
  }
  if (code === 'murcottd_outgoing_stop_incomplete') {
    return t(
      'auto.components.settings.managedServers.outcome.stopIncomplete',
      'Not done: Murcott couldn’t confirm the current server exited, so it did not start the update. Check murcottd.log in the server’s install folder under ~/.murcott-remote on the host before trying again.'
    )
  }
  if (code === 'murcottd_rollback_stop_incomplete') {
    return t(
      'auto.components.settings.managedServers.outcome.rollbackStopIncomplete',
      'Not done: Murcott couldn’t confirm the current server exited, so it did not roll back. Check murcottd.log in the server’s install folder under ~/.murcott-remote on the host before trying again.'
    )
  }
  if (result.outcome === 'deferred' || result.outcome === 'pending') {
    return t(
      'auto.components.settings.managedServers.outcome.deferred',
      'Not done yet: the server isn’t ready for this. Try again later.'
    )
  }
  return t(
    'auto.components.settings.managedServers.outcome.failed',
    'Murcott couldn’t finish this on the server. Try again.'
  )
}
