// Lines in the shape Claude Code 2.1.358 writes them (looked at in a conversation of a test bot,
// 2026-12-24), with made-up words. `put` appends; nothing here is a real conversation.
import { appendFileSync, mkdirSync, mkdtempSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

export function transcript(t,cli) {
  const root = mkdtempSync(join(tmpdir(),'cli-file-')), path = join(root,cli+'.jsonl')
  t.after(() => rmSync(root,{recursive:true,force:true}))
  let n = 0
  const at = ms => new Date(ms).toISOString()
  const base = (type,ms,more) => ({parentUuid:null,isSidechain:false,type,uuid:'u'+ ++n,timestamp:at(ms),sessionId:cli,version:'2.1.358',...more})
  const raw = text => appendFileSync(path,text)
  const put = row => { raw(JSON.stringify(row)+'\n'); return row }
  const model = (ms,content,more = {}) => put(base('assistant',ms,{message:{model:'claude-haiku-5-5',id:'m'+n,type:'message',role:'assistant',content:[content],stop_reason:null,...more}}))
  return {root,path,raw,put,base,
    start:() => writeFileSync(path,''),
    size:() => statSync(path).size,
    user:(ms,pid,text,more = {}) => put(base('user',ms,{promptId:pid,message:{role:'user',content:text},...more})),
    say:(ms,text,more) => model(ms,{type:'text',text},more),
    // What the CLI writes where an answer should have been. `fields` are those of tests/session-fixtures/failures.mjs.
    fail:(ms,text,fields) => put(base('assistant',ms,{...fields,isApiErrorMessage:true,
      message:{model:'<synthetic>',id:'m'+n,type:'message',role:'assistant',content:[{type:'text',text}],stop_reason:'stop_sequence'}})),
    call:(ms,id,name,input) => model(ms,{type:'tool_use',id,name,input},{stop_reason:'tool_use'}),
    result:(ms,pid,id,content,toolUseResult,error = false) => put(base('user',ms,{promptId:pid,toolUseResult,
      message:{role:'user',content:[{tool_use_id:id,type:'tool_result',content,is_error:error}]}})),
    note:type => put({type,sessionId:cli}),
    helper(id,meta) {
      const dir = join(root,cli,'subagents'); mkdirSync(dir,{recursive:true})
      writeFileSync(join(dir,`agent-${id}.meta.json`),JSON.stringify(meta))
    },
    helperRaw(id,raw) {
      const dir = join(root,cli,'subagents'); mkdirSync(dir,{recursive:true})
      appendFileSync(join(dir,`agent-${id}.jsonl`),raw)
    },
    helperSay(id,model) {
      this.helperRaw(id,JSON.stringify({type:'assistant',message:{model,role:'assistant',content:[{type:'text',text:'done'}]}})+'\n')
    }}
}
