import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { buildMurcottdNode } from './build-murcottd-node.mjs'
import { currentTarget } from './server-build-target.mjs'
import { buildMurcottdNodeJavaScript } from '../server-bundle/murcottd-node-javascript.mjs'

const sharedJavaScript = join(process.env.RUNNER_TEMP, 'murcottd-qualification-javascript')
if (process.argv[2] === 'javascript') {
  // Refuse to mix bundles from different checkouts.
  mkdirSync(sharedJavaScript)
  await buildMurcottdNodeJavaScript(sharedJavaScript)
} else if (process.argv[2] === 'assemble') {
  await buildMurcottdNode({
    target: currentTarget(),
    outputDir: join(process.cwd(), 'out', 'murcottd'),
    sharedJavaScript
  })
} else {
  throw new Error('Expected javascript or assemble')
}
