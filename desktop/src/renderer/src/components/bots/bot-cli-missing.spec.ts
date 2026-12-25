import { afterEach, expect, it, vi } from 'vitest'
import { toast } from 'sonner'
import { sayCliMissing } from './bot-cli-missing'

const missing = { response: { error: { data: { cliMissing: 'claude' } } } }
const kept = vi.fn()
const said = () => vi.mocked(toast.error).mock.calls
const press = () => (said().at(-1)?.[1]?.action as unknown as { onClick: (event: unknown) => void }).onClick({ preventDefault: kept })

vi.mock('sonner', () => ({ toast: { error: vi.fn(), dismiss: vi.fn() } }))
afterEach(() => vi.clearAllMocks())

it('names the CLI that is missing and how to get it, and stays', () => {
  expect(sayCliMissing('b1', missing, async () => {})).toBe(true)
  const [title, options] = said()[0]!
  expect(title).toMatch(/Claude.* is not installed/)
  expect(options?.duration).toBe(Infinity)
  expect(options?.description).toMatch(/Install it.*`claude`.*sign in/)
})

it('goes when trying again works, and is said again when it does not', async () => {
  sayCliMissing('b1', missing, async () => {})
  press()
  expect(kept).toHaveBeenCalled()
  await vi.waitFor(() => expect(toast.dismiss).toHaveBeenCalledWith('bot-home-refused:b1'))
  sayCliMissing('b1', missing, () => Promise.reject(missing))
  press()
  await vi.waitFor(() => expect(said()).toHaveLength(3))
})

it('leaves every other failure alone', () => {
  expect(sayCliMissing('b1', new Error('gone'), async () => {})).toBe(false)
  expect(said()).toHaveLength(0)
})
