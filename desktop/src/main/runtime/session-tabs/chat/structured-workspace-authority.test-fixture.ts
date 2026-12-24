import type { MurcottRuntimeService } from '../../murcott-runtime'

export const availableRevealWorkspace: MurcottRuntimeService['prepareStructuredAgentSessionRevealWorkspace'] =
  async () => ({
    current: () => true,
    check: () => {},
    release: Object.assign(() => {}, { isCurrent: () => true })
  })
