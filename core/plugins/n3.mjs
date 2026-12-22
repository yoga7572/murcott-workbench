import { ENV_PREFIX } from '../../mods/workbench/product.mjs'
import { engine } from '../host-engine.mjs'
import { owner,id,keys,need,digest } from './protocol.mjs'

// Additive alternative for the trusted N3 composition root. No monkey patch
// on global ledger exports or HTTP surface. p.cache is invalidated by N3 writes.
export function pluginEngine(store,services,options={}) {
  const projects=new Map()
  for(const [p,item] of store.projects){
    const s=services.get(p)
    if(s)need(s.project===p&&s.actor===item.owner,'SERVICE_BINDING')
    projects.set(p,s?{...item,api:s.api}:item)
  }
  const eng=engine({...store,projects},options)
  return {...eng,route(a,method,path,q,b,socket){
    const value=eng.route(a,method,path,q,b,socket),s=services.get(a.p)
    if(!s||method!=='GET'||path.join('/')!=='v1/projects/'+a.p+'/queues')return value
    const extra=s.queues({project:a.p,actor:a.actor,role:a.k})
    return {...value,decision:[...value.decision,...extra.decision],anomalies:[...value.anomalies,...extra.anomalies]}
  }}
}
// Directly usable with startHost({root,adapters}). The existing standalone
// startHost does NOT install the post-commit hook. Never drive from historical SSE.
export function seatAdapters({project,identity,config,host,bind,exceptions=()=>{}}) {
  owner(identity,project)
  function checkOwner(i){need(i?.project===project&&i.actor===identity.actor,'OWNER_BINDING_REQUIRED')}
  return {
    seats({identity:i,path,query,body}) {
      owner(i,project);checkOwner(i)
      return {project,seats:Object.keys(config.seats),routes:structuredClone(config.routes)}
    },
    deliver({identity:i,seat,ref,bytes,env}) {
      checkOwner(i);need(keys(i,'project','task','actor')&&id(i.task)&&id(seat)&&id(ref)&&Buffer.isBuffer(bytes))
      const name=config.seats[seat];need(typeof name==='string','UNKNOWN_SEAT')
      // Binding is synchronous, private, exact dispatch only. Never send env to the guest.
      const job=bind({project,task:i.task,seat,ref,env})
      need(job&&id(job.role)&&typeof job.submit==='function','NO_SCOPED_SINK')
      const packet=new TextDecoder('utf-8',{fatal:true,ignoreBOM:true}).decode(bytes)
      const r=host.call(name,'seat','dispatch',{seat,ref,packet,template:config.templates[job.role]??''})
      return Promise.resolve(r).then(async ack=>{
        need(ack.acceptedBytes===bytes.length,'BYTE_ACK_MISMATCH')
        // N3-scoped submit does not become the owner or create a receipt on a mere candidate.
        if(ack.candidate!==null)await job.submit({candidate:ack.candidate})
        return ack.acceptedBytes
      }).catch(()=>{exceptions({project,seat,ref,code:'SEAT_UNCONFIRMED'});throw Error('SEAT_UNCONFIRMED')})
    }
  }
}

const eventId=(tag,...parts)=>'n8-'+tag+'-'+digest(JSON.stringify(parts)).slice(0,24)
// Uses the REAL N3 engine's seat credential, packet, immutable event and assigned
// write routes. The only cleartext bearer stays in this host-side closure.
export function bindN3Seat(getEngine,localCheck) {
  return ({project,task,seat,ref,env})=>{
    const eng=getEngine(),token=env[ENV_PREFIX+'_TOKEN'],q=new URLSearchParams()
    function live(){
      const a=eng.auth(token,true)
      need(a.k==='job'&&a.p===project&&a.task===task&&a.seat===seat&&a.ref===ref,'INACTIVE_SEAT')
      return a
    }
    const route=(method,parts,body)=>eng.route(live(),method,['v1','projects',project,...parts],q,body)
    const c=route('GET',['events',ref]).event.command
    need(c.kind==='dispatch'&&c.id===ref&&c.seat===seat&&c.task===task)
    const tuple={task,seat,gen:c.gen,rev:c.rev,job:c.job}
    return {role:c.role,async submit({candidate:cand}) {
      need(id(cand))
      if(c.role==='dev')route('POST',['events'],{...tuple,id:eventId('c',ref,cand),kind:'candidate',cand,ref,text:'Plugin candidate: '+cand})
      else need(c.role==='review'&&c.target===cand,'TARGET_MISMATCH')
      if(typeof localCheck!=='function')return
      const r=await localCheck({project,task,seat,ref,candidate:cand})
      need(keys(r,'candidate','outcome','evidence')&&r.candidate===cand&&
        ['passed','failed'].includes(r.outcome)&&id(r.evidence),'NO_LOCAL_EVIDENCE')
      route('POST',['events'],{...tuple,id:eventId('r',ref,cand),kind:'receipt',cand,
        work:r.outcome==='passed'?'DONE':'BLOCKED',text:'Local check: '+r.evidence})
    }}
  }
}
// Concrete N2 review dispatch + addressed bounded handoff. Supply an owner-bound
// N3 append and private Core admission/measurement, NEVER an HTTP-supplied callback.
export function dispatchReview({read,append,handOff}) {
  return x=>{
    need(x.admit()&&x.origin==='automatic','NOT_ELIGIBLE')
    const v=read(x.project,x.task),prior=v.lines.find(l=>l.line===x.line)
    need(!prior||prior.role==='review'&&prior.target===x.candidate,'INCOMPATIBLE_REVIEW_LINE')
    const ref=eventId('d',x.project,x.task,x.mandate,x.event)
    const d={id:ref,kind:'dispatch',task:x.task,rev:v.revision,gen:(prior?.generation??0)+1,line:x.line,
      role:'review',job:eventId('j',x.project,x.task,x.mandate,x.event),seat:x.seat,target:x.candidate}
    need(x.admit(),'NOT_ELIGIBLE');const r=append(x.project,d)
    need(r.inserted===true&&r.id===ref&&x.admit(),'UNCONFIRMED_DISPATCH')
    return handOff({...x,ref,job:d.job}) // synchronously start, only ACK/measure may await
  }
}
