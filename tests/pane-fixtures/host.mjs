import { registerPaneRpc } from '../../core/pane/rpc.mjs'
export function mount(tabs, terminals, processes) {
  const methods = new Map(), streams = new Map()
  registerPaneRpc({method:(k,v) => methods.set(k,v),stream:(k,v) => streams.set(k,v)}, {tabs,terminals,processes})
  return {
    methods, streams,
    call(name, params) { return methods.get(name)(params, {}) },
    sub(name, params) {
      const events = [], ctrl = new AbortController()
      let listener
      const stop = streams.get(name)(params, {signal:ctrl.signal,onBinary:fn => { listener=fn; return () => { listener=null } }},
        {result:v=>events.push(v),binary:b=>events.push(b),end:()=>events.push({type:'end'})})
      return {events, send:b=>listener?.(b), abort:()=>ctrl.abort(), stop}
    }
  }
}
