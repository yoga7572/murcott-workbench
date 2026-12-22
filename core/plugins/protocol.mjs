import { createHash } from 'node:crypto'
import { PRODUCT_NAME } from '../../mods/workbench/product.mjs'

export const VERSION=1, PRODUCT=PRODUCT_NAME
export const need=(ok,code='INVALID')=>{if(!ok) throw Error(code)}
export const id=x=>typeof x==='string' && /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,95}$/.test(x)
export const dict=x=>x!==null && typeof x==='object' && !Array.isArray(x)
export const keys=(o,...names)=>dict(o) && names.every(k=>Object.hasOwn(o,k)) && Object.keys(o).length===names.length
export const count=n=>Number.isSafeInteger(n) && n>=0
export const digest=x=>createHash('sha256').update(x).digest('hex')
export const actions=Object.freeze(['dispatch-review','run-check','advance-task'])
export const kinds=Object.freeze(['seat','handoff','source','confirm','notify','routine'])
export function owner(i,p) {
  need(keys(i,'project','actor','role') && id(i.project) && i.project===p &&
    id(i.actor) && i.role==='owner','OWNER_BINDING_REQUIRED')
}
const words=s=>typeof s==='string' && Buffer.byteLength(s)<=262144
export function request(kind,op,b) {
  let ok=false
  switch(kind+':'+op) {
    case 'seat:dispatch':
      ok=keys(b,'seat','ref','packet','template') && id(b.seat) && id(b.ref) && words(b.packet) && words(b.template); break
    case 'handoff:export': case 'handoff:import':
      ok=keys(b,'assignment','artifact') && id(b.assignment) && id(b.artifact); break
    case 'source:get': case 'confirm:prepare': case 'notify:notice':
      ok=keys(b,'ref') && id(b.ref); break
    case 'routine:plan':
      ok=keys(b,'mandate','event','candidate','line','actions','seats','lines') &&
        [b.mandate,b.event,b.candidate,b.line].every(id) &&
        [b.seats,b.lines].every(a=>Array.isArray(a)&&a.length>0&&a.every(id)) &&
        Array.isArray(b.actions)&&b.actions.every(x=>actions.includes(x)); break
  }
  need(ok,'BAD_REQUEST')
}
export function answer(kind,op,r) {
  let ok=false
  switch(kind+':'+op) {
    case 'seat:dispatch': ok=keys(r,'acceptedBytes','candidate') && count(r.acceptedBytes) && (r.candidate===null||id(r.candidate)); break
    case 'handoff:export': case 'handoff:import': ok=keys(r,'artifact') && id(r.artifact); break
    case 'source:get': ok=keys(r,'original') && (r.original===null||id(r.original)); break
    case 'confirm:prepare': ok=keys(r,'pending') && id(r.pending); break
    case 'notify:notice': ok=keys(r,'seen') && r.seen===true; break
    case 'routine:plan': ok=keys(r,'kind','seat','line') && id(r.kind)&&id(r.seat)&&id(r.line) ||
      keys(r,'decision')&&r.decision==='owner-required'; break
  }
  need(ok,'BAD_REPLY');return r
}
