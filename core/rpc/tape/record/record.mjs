// usage: node record.mjs SHOTS_DIR   (demo host already started by host.sh, terminal already created)
// Runs the tour, saves one screenshot per step and writes tape-run/steps.json.
import { mkdirSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { openClient, run } from './browser.mjs'
import { steps } from './tour.mjs'

const shots = resolve(process.argv[2] ?? join(run, 'shots'))
mkdirSync(shots, { recursive: true })
const { browser, page, errors } = await openClient()
await page.waitForTimeout(8000)
const results = []
for (const [index, [name, step]] of steps.entries()) {
  const before = errors.length
  let failure = null
  try {
    await step(page)
  } catch (error) {
    failure = error.message.split('\n')[0].slice(0, 200)
  }
  const shot = `${String(index).padStart(2, '0')}-${name}.png`
  await page.screenshot({ path: join(shots, shot) })
  results.push({ name, shot, failure, pageErrors: errors.slice(before) })
  console.log(failure ? 'FAIL' : 'ok  ', name, failure ?? '')
}
writeFileSync(join(run, 'steps.json'), JSON.stringify(results, null, 1))
await page.waitForTimeout(5000)
await browser.close()
