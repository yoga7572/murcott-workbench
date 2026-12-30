// Only the first-party window can edit boards. The agent's member door never registers this channel.
import { createHash, randomUUID } from 'node:crypto'
import { BoardService } from './lib/board.generated.mjs'
import { boardHost } from './herdr.mjs'

const channel = 'murcott-board-v1'
const required = value => {
  if (typeof value !== 'string' || !value.trim()) throw Error('Missing board or card.')
  return value
}
const projectInput = (request, places) => {
  if (!request.project) return {cwd:null}
  const p = places().find(x=>x.id === request.project && !x.connectionId)
  if (!p) throw Error('The project is no longer open.')
  return {cwd:p.root}
}
function note(value, key, max) {
  if (value === undefined) return undefined
  if (typeof value !== 'string' || value.length > max || value.includes('\0'))
    throw Error('Invalid ' + key + '.')
  return value.trim()
}
const details = q => ({ goal:note(q.goal,'goal',1000), lead:note(q.lead,'lead',100) })
const agentOf = value => {
  if (value === 'claude' || value === 'codex') return value
  if (value == null || value==='') return null
  throw Error('Unknown agent.')
}
export function openBoards({file, places, backend, env, confirm, onChange = ()=>{}}) {
  const namespace = createHash('sha256').update(file).digest('hex')
  const hub = boardHost({backend, places, env, confirm, namespace})
  let failure
  let revision = 0
  const changed = () => onChange(++revision)
  const service = new BoardService({file, herdr:()=>hub, changed})
  service.start()
  const tick = setInterval(()=>{ if (!failure) void hub.ensureOnline() }, 3000)
  tick.unref()
  const initial = hub.ensureOnline()
  let queue = Promise.resolve()
  const snapshot = (id,problem) => {
    const boards = service.list()
    const selected = boards.find(b=>b.id===id) ?? boards[0]
    return {boards, ...(selected ? service.get(selected.id) : {cards:[]}), problem,
      revision, online:hub.online(), projects:places().filter(p=>!p.connectionId).map(({id,root})=>({id,root}))}
  }
  async function request(q) {
    await initial
    if (failure) throw failure
    if (q.action === 'list') return snapshot(q.board)
    if (q.action === 'new') {
      const board = service.createBoard({ name:required(q.name), ...details(q), parallel:0, agent:agentOf(q.agent), ...projectInput(q,places) })
      return snapshot(board.id)
    }
    const board = service.get(required(q.board)).board
    if (board.id!==q.board) throw Error('Open this board again.')
    if (q.action==='rename') {
      service.updateBoard(board.id, {name:required(q.name), ...details(q), agent:agentOf(q.agent), ...projectInput(q,places)})
      return snapshot(board.id)
    }
    if (q.action==='delete') {
      if (service.get(board.id).cards.length) throw Error('Remove the cards first.')
      service.deleteBoard(board.id)
      return snapshot()
    }
    if (q.action==='add') {
      await service.addCard(board.id,{title:required(q.title),body:q.body,agent:agentOf(q.agent)})
      return snapshot(board.id)
    }
    const card = service.card(required(q.card))
    if (card.boardId!==board.id || card.updatedAt!==q.at) throw Error('Card changed. Reopen it before editing.')
    if (q.action==='saveResult') {
      if (!note(q.text,'result',100000)) throw Error('Empty result.')
      service.saveResult(card.id,q.text)
      return snapshot(board.id)
    }
    if (q.action==='screen') return hub.output(required(card.chat?.paneId))
    let result
    if (q.action==='remove') {
      if (card.column==='doing' || card.chat?.status==='working') throw Error('A running card cannot be removed.')
      service.deleteCard(card.id)
    } else if (q.action==='edit') {
      result = await service.updateCard(card.id,{title:required(q.title),body:q.body,agent:agentOf(q.agent),evidence:note(q.evidence,'evidence',5000),column:q.column})
    } else if (q.action==='move') {
      result = await service.updateCard(card.id,{column:required(q.column),index:q.index})
    } else if (q.action==='run') {
      if (card.chat && card.chat.status!=='gone') throw Error('A session already exists for this card.')
      result = await service.runCard(card.id,{})
    }
    else if (q.action==='send') result = await service.sendCard(card.id,{text:required(q.text)})
    else throw Error('Unknown board action.')
    return snapshot(board.id,result?.error)
  }
  return {
    run(q) {
      const next = queue.then(()=>request(q))
      queue=next.catch(error=>{
        if (error?.syscall || error?.code==='ENOSPC') { failure=error;service.stop();clearInterval(tick) }
      })
      return next
    },
    close(){clearInterval(tick);service.stop()}
  }
}

export function attachBoards({peer, ...options}) {
  const approvals = new Map()
  const send = data => {if (peer.connected) peer.send({channel,...data})}
  let boards, broken
  const confirm = detail=>new Promise(resolve=>{
    const id=randomUUID()
    const finish=ok=>{clearTimeout(timer);approvals.delete(id);resolve(ok)}
    const timer=setTimeout(()=>finish(false),90000)
    approvals.set(id,finish)
    send({type:'ask',id,detail})
  })
  const receive = async m => {
    if (m?.channel!==channel) return
    if (m.type==='answer') return approvals.get(m.id)?.(m.ok===true)
    if (m.type!=='request') return
    try {
      if (broken) throw broken
      if (!boards) {
        try { boards=openBoards({...options,confirm,onChange:()=>send({type:'changed'})}) }
        catch (error) { broken=error;throw error }
      }
      send({type:'result',id:m.id,value:await boards.run(m.data)})
    } catch (error) {
      send({type:'result',id:m.id,error:String(error.message||error).slice(0,400)})
    }
  }
  peer.on('message',receive)
  return ()=>{peer.off('message',receive);for(const finish of approvals.values())finish(false);boards?.close()}
}

export function boardWindow(peer, confirm, changed) {
  const pending=new Map()
  peer.on('message',async m=>{
    if(m?.channel!==channel)return
    if(m.type==='changed')return changed()
    if(m.type==='ask') {
      let ok=false
      try{ok=await confirm(m.detail)}catch{}
      if(peer.connected)peer.send({channel,type:'answer',id:m.id,ok})
    } else if(m.type==='result')pending.get(m.id)?.(m)
  })
  peer.once('exit',()=>{for(const done of pending.values())done({error:'Host disconnected. Refresh the board to check the result.'})})
  return data=>new Promise((resolve,reject)=>{
    if(!peer.connected)return reject(Error('Host disconnected.'))
    const id=randomUUID()
    const done=m=>{clearTimeout(timer);pending.delete(id);if(m.error)reject(Error(m.error));else resolve(m.value)}
    const timer=setTimeout(()=>done({error:'No reply. Refresh the board to check the result.'}),120000)
    pending.set(id,done)
    peer.send({channel,type:'request',id,data},err=>{if(err)done({error:'Could not reach the board.'})})
  })
}
