// Exit 0 means JSON was printed; read its outcome. Exit 64 is invalid input, 1 is failure without exit proof.
import {
  MURCOTTD_CANCEL_MANAGED_STOP_FLAG,
  MURCOTTD_COMPLETE_MANAGED_STOP_FLAG,
  MURCOTTD_MANAGED_STOP_REQUEST_FILE_FLAG,
  MurcottdManagedStopRequestSchema,
  type MurcottdManagedStopCancellation,
  type MurcottdManagedStopCompletion,
  type MurcottdManagedStopRequest
} from '../../../../shared/remote-runtime/murcottd-lifecycle/murcottd-stop-request'
import { cancelMurcottdManagedStop } from './murcottd-managed-stop-cancellation'
import { readMurcottdCompletedStopReceipt } from './murcottd-completed-stop-receipt'
import { readMurcottdManagedStopRequest } from './murcottd-managed-stop-request'
import { ZodError } from 'zod'
import {
  completeMurcottdManagedStop,
  type MurcottdManagedStopCompletionOptions
} from './murcottd-managed-stop-completion'

export async function runMurcottdManagedStopCommand(
  argv: readonly string[],
  options: MurcottdManagedStopCompletionOptions = {}
): Promise<MurcottdManagedStopCompletion> {
  const request = parseRequestArgument(argv, MURCOTTD_COMPLETE_MANAGED_STOP_FLAG)
  const verdict = await completeMurcottdManagedStop(request, options)
  const retirement =
    verdict === 'exited' && request.retireIdleDaemon
      ? readMurcottdCompletedStopReceipt(request)?.retirement
      : undefined
  const completion: MurcottdManagedStopCompletion = {
    ...request,
    kind: 'murcottd_managed_stop_completion',
    verdict,
    receiptPersisted: verdict === 'exited',
    ...(retirement ? { retirement } : {})
  }
  process.stdout.write(`${JSON.stringify(completion)}\n`)
  return completion
}

export function runMurcottdManagedStopCancelCommand(
  argv: readonly string[]
): MurcottdManagedStopCancellation {
  const request = parseRequestArgument(argv, MURCOTTD_CANCEL_MANAGED_STOP_FLAG)
  const cancellation: MurcottdManagedStopCancellation = {
    ...request,
    kind: 'murcottd_managed_stop_cancellation',
    outcome: cancelMurcottdManagedStop(request)
  }
  process.stdout.write(`${JSON.stringify(cancellation)}\n`)
  return cancellation
}

function parseRequestArgument(argv: readonly string[], flag: string): MurcottdManagedStopRequest {
  if (argv[0] !== flag) {
    throw new Error('murcottd_managed_stop_invalid_arguments')
  }
  if (argv[1] === MURCOTTD_MANAGED_STOP_REQUEST_FILE_FLAG) {
    if (argv.length !== 3 || !argv[2]) {
      throw new Error('murcottd_managed_stop_invalid_arguments')
    }
    return readMurcottdManagedStopRequest(argv[2])
  }
  if (argv.length !== 2 || !argv[1]) {
    throw new Error('murcottd_managed_stop_invalid_arguments')
  }
  return MurcottdManagedStopRequestSchema.parse(JSON.parse(argv[1]))
}

export const MURCOTTD_MANAGED_STOP_EXIT_VERDICT = 0
export const MURCOTTD_MANAGED_STOP_EXIT_FAILED = 1
export const MURCOTTD_MANAGED_STOP_EXIT_USAGE = 64

export async function runMurcottdManagedStopCommandAndExit(argv: readonly string[]): Promise<void> {
  let code = MURCOTTD_MANAGED_STOP_EXIT_VERDICT
  try {
    if (argv[0] === MURCOTTD_CANCEL_MANAGED_STOP_FLAG) {
      runMurcottdManagedStopCancelCommand(argv)
    } else {
      await runMurcottdManagedStopCommand(argv)
    }
  } catch (error) {
    console.error('murcottd: managed stop failed:', error)
    code =
      error instanceof ZodError ||
      error instanceof SyntaxError ||
      (error instanceof Error && error.message === 'murcottd_managed_stop_invalid_arguments')
        ? MURCOTTD_MANAGED_STOP_EXIT_USAGE
        : MURCOTTD_MANAGED_STOP_EXIT_FAILED
  }
  // Drain stdout before exit: callers read the result to EOF.
  process.stdout.write('', () => process.exit(code))
}
