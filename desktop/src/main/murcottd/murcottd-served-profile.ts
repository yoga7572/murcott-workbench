// The Murcott profile this murcottd opened at startup, which it serves for the process's life.

let served: string | null = null

export function recordMurcottdServedProfile(profileId: string): void {
  served = profileId
}

/** Null before a profile opens: nothing is served yet. */
export function murcottdServedProfileId(): string | null {
  return served
}
