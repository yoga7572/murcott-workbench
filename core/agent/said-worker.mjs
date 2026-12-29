// Files, caches, JSON parsing, normalization and matching stay off the host event loop.
import { parentPort, workerData } from 'node:worker_threads'
import { openEarlier } from './earlier.mjs'
import { textCache } from './said.mjs'
import { searchPass } from './said-query.mjs'

let places = [], signal = null, queue = Promise.resolve()
const interrupted = () => signal && Atomics.load(signal, 0) !== 0
const earlier = openEarlier({places:() => places, env:{CLAUDE_CONFIG_DIR:workerData.config, CODEX_HOME:workerData.codexHome},
  selectedHome:workerData.codexSelected ? workerData.codexHome : '',
  sampleBudget:8*1024*1024, interrupted})
const cache = textCache(), pages = new Map(), catalog = {signature:'',generation:0}
parentPort.on('message', job => {
  queue = queue.then(async () => {
    const {id,req,list,historyDays} = job
    places = list; signal = job.signal
    const stop = () => { if (interrupted()) throw Error('Interrupted') }
    try {
      stop()
      const out = await searchPass({req,places,earlier,cache,pages,catalog,historyDays,stop,
        progress:p => parentPort.postMessage({id,progress:p})})
      stop()
      parentPort.postMessage({id,...out})
    } catch (err) {
      parentPort.postMessage({id, ...(err.code === 'invalid_argument' ? {error:err.message} :
        {result:{kind:'unavailable',reason:'not-ready'}}), status:{phase:'degraded', filesDue:0}})
    }
  })
})
