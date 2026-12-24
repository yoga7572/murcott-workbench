/** Standalone compiled `murcottd` executable names used by zero-Node distribution slots. */
export const MURCOTTD_STANDALONE_POSIX_EXECUTABLE = 'murcottd'
export const MURCOTTD_STANDALONE_WINDOWS_EXECUTABLE = 'murcottd.exe'

export function murcottdStandaloneExecutable(target: string): string {
  return target === 'win32' || target.startsWith('win32-')
    ? MURCOTTD_STANDALONE_WINDOWS_EXECUTABLE
    : MURCOTTD_STANDALONE_POSIX_EXECUTABLE
}
