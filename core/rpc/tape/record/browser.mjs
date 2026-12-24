// Opens the borrowed web client against the demo host in headless Chromium, with the recording sink installed.
// Raw frames go to tape-run/raw.jsonl (mode 600, never committed). The pairing link is read, never printed.
import { appendFileSync, readFileSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { join, resolve } from 'node:path'

export const clone = resolve(import.meta.dirname, '../../../..')
export const run = join(clone, 'tape-run')
const { chromium } = createRequire(join(clone, 'desktop/package.json'))('playwright')

export async function openClient() {
  const line = readFileSync(join(run, 'serve.log'), 'utf8')
    .split('\n')
    .find((l) => l.includes('murcott_server_ready'))
  const url = JSON.parse(line).pairing.webClientUrl
  const raw = join(run, 'raw.jsonl')
  writeFileSync(raw, '', { mode: 0o600 })
  // The installed headless shell may be one revision behind playwright's; TAPE_CHROMIUM points at it.
  const browser = await chromium.launch({ executablePath: process.env.TAPE_CHROMIUM || undefined })
  const context = await browser.newContext({ viewport: { width: 1600, height: 1000 }, locale: 'en-US' })
  await context.exposeBinding('__murTapeHost', (_source, entry) => appendFileSync(raw, `${entry}\n`))
  await context.addInitScript(() => {
    globalThis.__murTapeSink = (entry) => void globalThis.__murTapeHost(entry)
  })
  // Everything the page loads must come from the demo host.
  await context.route(/^https?:\/\/(?!127\.0\.0\.1[:/])/, (route) => route.abort())
  const page = await context.newPage()
  page.setDefaultTimeout(30_000)
  const errors = []
  page.on('pageerror', (error) => errors.push(String(error).slice(0, 300)))
  await page.goto(url, { timeout: 180_000 })
  return { browser, page, errors }
}
