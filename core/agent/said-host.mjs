// The host owns the catalog, consent, outstanding request, and lifetime of its scanner.
import { scope } from './said-scope.mjs'
import { Worker } from 'node:worker_threads'
import { RpcError } from '../rpc/host.mjs'

const unavailable = reason => ({ kind:'unavailable', reason })
export function openSaid({ places, config, codexHome, codexSelected = false, policy = () => ({enabled:true, historyDays:null}) }) {
  let worker, active, lastCatalog, closed = false, seq = 0
  const initial = () => ({ supportedAgents:codexHome ? ['claude','codex'] : ['claude'], enabled:!closed && policy().enabled === true,
    phase:closed ? 'closed' : 'idle', filesIndexed:0, filesDue:0, filesFailed:0, degradedRoots:[],
    lastReconcileAt:null, lastSweepCompletedAt:null, generation:0 })
  let status = initial()
  function interrupt(reason) {
    if (!active) return
    Atomics.store(active.signal, 0, 1)
    active.resolve(unavailable(reason))
    active = null
  }
  let retiring = Promise.resolve()
  function dispose() {
    if (worker) {
      const old = worker
      worker = null
      retiring = Promise.all([retiring, old.terminate()]).then(() => {})
    }
  }
  function reset() {
    interrupt(closed || !policy().enabled ? 'disabled' : 'not-ready')
    dispose(); status = initial()
  }
  function catalog() {
    return places().map(({id,root,repoId,repoName}) => ({id,root,repoId,repoName})).sort((a,b) => a.id.localeCompare(b.id))
  }
  function start() {
    if (worker) return
    const w = new Worker(new URL('./said-worker.mjs', import.meta.url), {workerData:{config,codexHome,codexSelected}, execArgv:[]})
    worker = w
    w.on('message', msg => {
      if (w !== worker || !active || msg.id !== active.id) return
      const now = catalog()
      if (JSON.stringify(now) !== active.catalog || JSON.stringify(policy()) !== active.policy) {
        if (active.within && !scope(now,active.within).length) interrupt('scope-unknown')
        reset()
        return
      }
      if (msg.progress) { Object.assign(status, msg.progress); return }
      const request = active
      active = null
      if (msg.status) Object.assign(status, msg.status)
      if (msg.error) request.reject(new RpcError('invalid_argument', msg.error))
      else request.resolve(msg.result)
    })
    function stopped() {
      if (worker !== w) return
      worker = null
      interrupt('not-ready'); status = {...initial(), phase:'degraded'}
    }
    w.on('error', stopped); w.on('exit', stopped)
    w.unref()
  }
  return {
    async search(req) {
      if (closed || !policy().enabled) return unavailable('disabled')
      interrupt('not-ready')
      const list = catalog(), snapshot = JSON.stringify(list), configPolicy = policy()
      if (snapshot !== lastCatalog) { dispose(); lastCatalog = snapshot }
      start()
      const signal = new Int32Array(new SharedArrayBuffer(4)), id = ++seq
      const {promise,resolve,reject} = Promise.withResolvers()
      active = {id,signal,resolve,reject,within:req?.within,catalog:snapshot,policy:JSON.stringify(configPolicy)}
      status = {...initial(), phase:'indexing', lastReconcileAt:Date.now(), generation:status.generation}
      worker.ref()
      // Do not copy an arbitrarily long string to the worker just to report a truncated query.
      const request = typeof req?.query === 'string' && req.query.length > 8192 ? {...req,query:req.query.slice(0,8193)} : req
      worker.postMessage({id,req:request,list,signal,historyDays:configPolicy.historyDays})
      return promise.finally(() => { if (!active) worker?.unref() })
    },
    status:() => ({...status, enabled:!closed && policy().enabled === true}),
    selectCodexHome(home,selected) {
      codexHome = home
      codexSelected = selected
      reset()
    },
    reset,
    async close() { closed = true; reset(); await retiring }
  }
}
