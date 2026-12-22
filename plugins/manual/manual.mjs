#!/usr/bin/env node
// Built-in manual channel selects a host-issued artifact handle. The host, not
// this process, performs all approved filesystem operations. No credentials.
try {
  let s=''
  for await(const c of process.stdin){s+=c;if(s.length>16384)throw Error()}
  const f=JSON.parse(s)
  if(f.version!==1||f.kind!=='handoff'||!['export','import'].includes(f.op)||
     typeof f.body.artifact!=='string')throw Error()
  console.log(JSON.stringify({version:1,result:{artifact:f.body.artifact}}))
} catch {process.exitCode=1}
