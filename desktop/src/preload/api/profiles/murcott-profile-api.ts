import type {
  AccountDeletionPreviewResult,
  AccountDeletionStartArgs,
  AccountDeletionStartResult
} from '../../../shared/murcott-profiles/account-deletion'
import type {
  MurcottCloudSignInProgress,
  ConnectCurrentMurcottProfileResult,
  CreateCloudLinkedMurcottProfileArgs,
  CreateCloudLinkedMurcottProfileResult,
  CreateLocalMurcottProfileArgs,
  CreateLocalMurcottProfileResult,
  FindMurcottProfileProjectsByPathArgs,
  FindMurcottProfileProjectsByPathResult,
  MurcottProfileAuthStatus,
  MurcottProfileListResult,
  RefreshCurrentMurcottProfileAuthResult,
  SelectMurcottProfileOrgArgs,
  SelectMurcottProfileOrgResult,
  SignOutCurrentMurcottProfileResult,
  SwitchMurcottProfileArgs,
  SwitchMurcottProfileResult,
  TransferMurcottProfileProjectArgs,
  TransferMurcottProfileProjectResult
} from '../../../shared/murcott-profiles/murcott-profiles'
import type {
  MurcottCloudConsoleOpenArgs,
  MurcottCloudConsoleOpenResult
} from '../../../shared/murcott-cloud-console'

export type MurcottProfileApi = {
  /** True when main detected an OS managed policy at birth, before async authStatus resolves. */
  initialManagedDevice?: boolean
  list: () => Promise<MurcottProfileListResult>
  authStatus: () => Promise<MurcottProfileAuthStatus>
  /** Fires when main changed the stored auth status on its own (e.g. a revoked session). */
  onAuthStatusChanged: (callback: () => void) => () => void
  createLocal: (args?: CreateLocalMurcottProfileArgs) => Promise<CreateLocalMurcottProfileResult>
  createCloudLinked: (
    args?: CreateCloudLinkedMurcottProfileArgs
  ) => Promise<CreateCloudLinkedMurcottProfileResult>
  switchProfile: (args: SwitchMurcottProfileArgs) => Promise<SwitchMurcottProfileResult>
  transferProject: (
    args: TransferMurcottProfileProjectArgs
  ) => Promise<TransferMurcottProfileProjectResult>
  findProjectProfiles: (
    args: FindMurcottProfileProjectsByPathArgs
  ) => Promise<FindMurcottProfileProjectsByPathResult>
  connectCurrent: () => Promise<ConnectCurrentMurcottProfileResult>
  signInProgress: () => Promise<MurcottCloudSignInProgress | null>
  onSignInProgressChanged: (
    callback: (progress: MurcottCloudSignInProgress | null) => void
  ) => () => void
  cancelSignIn: () => Promise<void>
  refreshAuth: () => Promise<RefreshCurrentMurcottProfileAuthResult>
  signOutCurrent: () => Promise<SignOutCurrentMurcottProfileResult>
  selectOrg: (args: SelectMurcottProfileOrgArgs) => Promise<SelectMurcottProfileOrgResult>
  /** Opens a web console page in the system browser, signed in when auth issues a ticket. */
  openCloudConsole: (args: MurcottCloudConsoleOpenArgs) => Promise<MurcottCloudConsoleOpenResult>
  accountDeletionPreview: () => Promise<AccountDeletionPreviewResult>
  accountDeletionStart: (args: AccountDeletionStartArgs) => Promise<AccountDeletionStartResult>
}
