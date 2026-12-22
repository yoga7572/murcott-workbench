// Fixed child, not package JS. Guest code only sees linear memory, not WASI or Node.
let n=0;const data=[]
try {
  for await(const part of process.stdin){n+=part.length;if(n>4*1024*1024)throw Error();data.push(part)}
  const {module:bin,frame}=JSON.parse(Buffer.concat(data))
  const m=await WebAssembly.compile(Buffer.from(bin,'base64')), imports=WebAssembly.Module.imports(m)
  if(imports.length!==1||imports[0].module!=='env'||imports[0].name!=='memory'||imports[0].kind!=='memory')throw Error()
  const memory=new WebAssembly.Memory({initial:32,maximum:32})
  const {exports:e}=await WebAssembly.instantiate(m,{env:{memory}})
  const input=Buffer.from(frame)
  if(input.length>1048576||typeof e.run!=='function')throw Error()
  new Uint8Array(memory.buffer,0,input.length).set(input)
  // Output lives in the second MiB. Guest supplies length, not an OS handle or path.
  const len=e.run(input.length)
  if(!Number.isSafeInteger(len)||len<1||len>1048576)throw Error()
  process.stdout.write(Buffer.from(memory.buffer,1048576,len))
} catch {process.exitCode=1}
