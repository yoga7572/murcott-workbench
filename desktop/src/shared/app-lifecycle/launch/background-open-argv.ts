/** `murcott-shell open` launches carry this so Murcott shows its window without taking the foreground. */
export const BACKGROUND_OPEN_ARG = '--murcott-background-open'

export function argvRequestsBackgroundOpen(argv: readonly string[]): boolean {
  return argv.includes(BACKGROUND_OPEN_ARG)
}
