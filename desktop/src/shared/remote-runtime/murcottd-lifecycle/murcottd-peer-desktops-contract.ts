import { z } from 'zod'
import { lazyZodSchema } from '../../schema/lazy-zod-schema'

// Why: a WSL host's server is one per Linux login, so other Murcott desktops may share it.
export const MURCOTTD_PEER_DESKTOPS_METHOD = 'host.peerDesktops'
// A desktop names its installation on its long-lived control socket, so peers tell installations apart.
export const MURCOTTD_DECLARE_CLIENT_METHOD = 'host.declareClient'

const ClientInstanceIdSchema = lazyZodSchema(() => z.string().regex(/^[A-Za-z0-9_-]{8,128}$/))

export const MurcottdDeclareClientParamsSchema = lazyZodSchema(() =>
  z.object({ clientInstanceId: ClientInstanceIdSchema }).strict()
)

/** The caller's own installation, so none of its sockets count as another desktop. */
export const MurcottdPeerDesktopsParamsSchema = lazyZodSchema(() =>
  z.object({ clientInstanceId: ClientInstanceIdSchema.optional() }).strict()
)

/** Other desktop installations with a declared control socket open on this server right now. */
export const MurcottdPeerDesktopsResultSchema = lazyZodSchema(() =>
  z.object({
    peers: z.array(z.object({ name: z.string() }))
  })
)

export type MurcottdPeerDesktopsResult = z.infer<typeof MurcottdPeerDesktopsResultSchema>
