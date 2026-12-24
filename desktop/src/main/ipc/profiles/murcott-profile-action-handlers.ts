import { ipcMain } from 'electron'
import type { Store } from '../../persistence/loading-store/store'
import type {
  CreateLocalMurcottProfileArgs,
  CreateLocalMurcottProfileResult,
  CreateCloudLinkedMurcottProfileArgs,
  CreateCloudLinkedMurcottProfileResult,
  FindMurcottProfileProjectsByPathArgs,
  FindMurcottProfileProjectsByPathResult,
  MurcottProfileAppExit,
  RefreshCurrentMurcottProfileAuthResult,
  SwitchMurcottProfileArgs,
  SwitchMurcottProfileResult,
  TransferMurcottProfileProjectArgs,
  TransferMurcottProfileProjectResult,
  ConnectCurrentMurcottProfileResult,
  SelectMurcottProfileOrgArgs,
  SelectMurcottProfileOrgResult,
  SignOutCurrentMurcottProfileResult
} from '../../../shared/murcott-profiles/murcott-profiles'
import {
  createLocalMurcottProfile,
  getMurcottProfileListState,
  setActiveMurcottProfile
} from '../../murcott-profiles/profile-index-store'
import { initializeNewMurcottProfileState } from '../../murcott-profiles/storage/new-profile-state'
import { getProfileUserDataPath } from '../../murcott-profiles/profile-storage-paths'
import { transferMurcottProfileProject } from '../../murcott-profiles/project-transfer/profile-project-transfer'
import { transferActiveProfileProject } from '../../murcott-profiles/project-transfer/profile-active-transfer'
import { findMurcottProfileProjectsByPath } from '../../murcott-profiles/catalog/profile-project-presence'
import {
  flushActiveProfileBeforeFileMutation,
  flushActiveProfileBeforeRelaunch
} from '../../murcott-profiles/storage/profile-persistence-deadline'
import { normalizeExecutionHostId } from '../../../shared/execution-host/execution-host'
import type { MurcottAccountService } from '../../murcott-profiles/murcott-account-service'
import {
  isMurcottCloudConsoleSection,
  type MurcottCloudConsoleOpenResult
} from '../../../shared/murcott-cloud-console'
import { cancelMurcottCloudSignIn } from '../../murcott-profiles/cloud-auth/profile-cloud-sign-in-progress'
import { isSignInRequiredByManagedPolicy } from '../../murcott-profiles/managed-policy/managed-policy-state'
import { profileIdFromArgs } from './murcott-profile-id-arg'
import { scheduleProfileRelaunch } from './murcott-profile-relaunch'
import { transferProjectArgsFromUnknown } from './murcott-profile-project-transfer-args'
import type { IpcHandleRegistrar } from '../lazy-ipc-handle-group'

export type RegisterMurcottProfileHandlersOptions = {
  onBeforeRelaunch?: () => void | Promise<void>
  onRelaunchCommitted?: () => void
}

function findProjectsByPathArgsFromUnknown(args: unknown): FindMurcottProfileProjectsByPathArgs {
  if (!args || typeof args !== 'object') {
    throw new Error('invalid_murcott_profile_project_path')
  }
  const candidate = args as FindMurcottProfileProjectsByPathArgs
  const path = typeof candidate.path === 'string' ? candidate.path.trim() : ''
  if (!path) {
    throw new Error('invalid_murcott_profile_project_path')
  }
  let executionHostId: FindMurcottProfileProjectsByPathArgs['executionHostId'] = null
  if (candidate.executionHostId !== null && candidate.executionHostId !== undefined) {
    if (typeof candidate.executionHostId !== 'string') {
      throw new Error('invalid_murcott_profile_project_path')
    }
    executionHostId = normalizeExecutionHostId(candidate.executionHostId)
    if (!executionHostId) {
      throw new Error('invalid_murcott_profile_project_path')
    }
  }
  return {
    path,
    connectionId:
      typeof candidate.connectionId === 'string' ? candidate.connectionId.trim() || null : null,
    executionHostId,
    excludeProfileId:
      typeof candidate.excludeProfileId === 'string'
        ? candidate.excludeProfileId.trim() || null
        : null
  }
}

function orgIdFromUnknown(args: unknown): string {
  if (!args || typeof args !== 'object') {
    throw new Error('invalid_murcott_profile_org_selection')
  }
  const orgId = (args as SelectMurcottProfileOrgArgs).orgId?.trim()
  if (!orgId) {
    throw new Error('invalid_murcott_profile_org_selection')
  }
  return orgId
}

function createCloudLinkedProfileArgsFromUnknown(
  args: unknown
): CreateCloudLinkedMurcottProfileArgs {
  if (!args || typeof args !== 'object') {
    return {}
  }
  const candidate = args as CreateCloudLinkedMurcottProfileArgs
  const orgId = typeof candidate.orgId === 'string' ? candidate.orgId.trim() : undefined
  const name = typeof candidate.name === 'string' ? candidate.name.trim() : undefined
  return {
    ...(orgId ? { orgId } : {}),
    ...(name ? { name } : {})
  }
}

async function runBeforeProfileRelaunch(
  options: RegisterMurcottProfileHandlersOptions
): Promise<void> {
  try {
    // The active profile or its writer already changed before this hook.
    options.onRelaunchCommitted?.()
    await options.onBeforeRelaunch?.()
  } catch (error) {
    console.warn(
      '[murcott-profiles] Pre-relaunch cleanup failed; continuing profile switch:',
      error instanceof Error ? error.name : typeof error
    )
  }
}

export function registerMurcottProfileActionHandlers(
  store: Store,
  murcottAccount: MurcottAccountService,
  options: RegisterMurcottProfileHandlersOptions = {},
  ipc: IpcHandleRegistrar = ipcMain
): void {
  function initializeProfile(id: string): Promise<void> {
    const settings = store.getSettings()
    return initializeNewMurcottProfileState(
      id,
      settings.telemetry,
      getProfileUserDataPath(),
      settings
    )
  }

  ipc.handle(
    'murcottProfiles:createLocal',
    async (
      _event,
      args?: CreateLocalMurcottProfileArgs
    ): Promise<CreateLocalMurcottProfileResult> => {
      if (isSignInRequiredByManagedPolicy()) {
        throw new Error('local_profile_disabled_by_managed_policy')
      }
      return createLocalMurcottProfile(args, getProfileUserDataPath(), initializeProfile)
    }
  )

  ipc.handle(
    'murcottProfiles:switch',
    async (event, args: SwitchMurcottProfileArgs): Promise<SwitchMurcottProfileResult> => {
      const profileId = profileIdFromArgs(args)
      const current = getMurcottProfileListState()
      if (profileId === current.activeProfileId) {
        return { status: 'already-active' }
      }
      if (isSignInRequiredByManagedPolicy()) {
        const target = current.profiles.find((profile) => profile.id === profileId)
        if (!target || target.kind === 'local' || !target.cloud) {
          throw new Error('local_profile_disabled_by_managed_policy')
        }
      }

      // Flush the source profile before switching the startup index; keep its writer alive through relaunch cleanup.
      await flushActiveProfileBeforeRelaunch(store)
      setActiveMurcottProfile(profileId)
      await runBeforeProfileRelaunch(options)

      return {
        status: scheduleProfileRelaunch('profile-switch', event.sender, 'profile-switched')
      }
    }
  )

  ipc.handle(
    'murcottProfiles:transferProject',
    async (
      event,
      rawArgs: TransferMurcottProfileProjectArgs
    ): Promise<TransferMurcottProfileProjectResult> => {
      const args = transferProjectArgsFromUnknown(rawArgs)
      const current = getMurcottProfileListState()
      if (args.targetProfileId === current.activeProfileId) {
        throw new Error('active_target_murcott_profile_transfer_requires_relaunch')
      }
      if (args.mode === 'move' && args.sourceProfileId === current.activeProfileId) {
        // Finish transfer before relaunch side effects so validation failure cannot strand the app quitting.
        const result = await transferActiveProfileProject(
          args,
          getProfileUserDataPath(),
          store,
          async () => {
            await runBeforeProfileRelaunch(options)
            scheduleProfileRelaunch('profile-transfer', event.sender)
          }
        )
        if (result.status === 'transferred') {
          await runBeforeProfileRelaunch(options)
          let appExit: MurcottProfileAppExit
          try {
            setActiveMurcottProfile(args.targetProfileId)
          } finally {
            // The source has already changed and its writer cannot resume.
            appExit = scheduleProfileRelaunch('profile-transfer', event.sender, 'project-moved')
          }
          return { ...result, appExit }
        }
        return result
      }
      if (args.sourceProfileId !== current.activeProfileId) {
        await store.flushPendingOrThrowAsync({ drainToStableGeneration: false })
        return transferMurcottProfileProject(args, getProfileUserDataPath())
      }
      const maintenance = await flushActiveProfileBeforeFileMutation(store)
      try {
        return transferMurcottProfileProject(args, getProfileUserDataPath())
      } finally {
        await maintenance.resume()
      }
    }
  )

  ipc.handle(
    'murcottProfiles:findProjectProfiles',
    (
      _event,
      rawArgs: FindMurcottProfileProjectsByPathArgs
    ): FindMurcottProfileProjectsByPathResult =>
      findMurcottProfileProjectsByPath(
        findProjectsByPathArgsFromUnknown(rawArgs),
        getProfileUserDataPath()
      )
  )

  ipc.handle('murcottProfiles:connectCurrent', (): Promise<ConnectCurrentMurcottProfileResult> =>
    murcottAccount.connect()
  )

  ipc.handle('murcottProfiles:cancelSignIn', (): void => cancelMurcottCloudSignIn())

  ipc.handle(
    'murcottProfiles:createCloudLinked',
    async (
      _event,
      rawArgs?: CreateCloudLinkedMurcottProfileArgs
    ): Promise<CreateCloudLinkedMurcottProfileResult> =>
      murcottAccount.createCloudLinked(
        createCloudLinkedProfileArgsFromUnknown(rawArgs),
        initializeProfile
      )
  )

  ipc.handle('murcottProfiles:refreshAuth', (): Promise<RefreshCurrentMurcottProfileAuthResult> =>
    murcottAccount.refreshAuth()
  )

  ipc.handle('murcottProfiles:signOutCurrent', (): Promise<SignOutCurrentMurcottProfileResult> =>
    murcottAccount.signOut()
  )

  ipc.handle(
    'murcottProfiles:selectOrg',
    async (_event, rawArgs: SelectMurcottProfileOrgArgs): Promise<SelectMurcottProfileOrgResult> =>
      murcottAccount.selectOrg(orgIdFromUnknown(rawArgs))
  )

  ipc.handle(
    'murcottProfiles:openCloudConsole',
    async (_event, rawArgs: unknown): Promise<MurcottCloudConsoleOpenResult> => {
      const section =
        typeof rawArgs === 'object' && rawArgs !== null && 'section' in rawArgs
          ? rawArgs.section
          : undefined
      if (!isMurcottCloudConsoleSection(section)) {
        return { status: 'failed', error: 'invalid_murcott_cloud_console_section' }
      }
      return murcottAccount.openConsole(section)
    }
  )
}
