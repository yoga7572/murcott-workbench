import { join } from 'node:path'

export const PROFILE_STATE_DATABASE_FILE_NAME = 'profile-state.db'

export function profileStateDatabaseFile(profileDirectory: string): string {
  return join(profileDirectory, PROFILE_STATE_DATABASE_FILE_NAME)
}

export function getMurcottProfileDataFile(profileId: string, userDataPath: string): string {
  return join(userDataPath, 'profiles', profileId, 'murcott-data.json')
}

export function getMurcottProfileStateDatabaseFile(
  profileId: string,
  userDataPath: string
): string {
  return profileStateDatabaseFile(join(userDataPath, 'profiles', profileId))
}
