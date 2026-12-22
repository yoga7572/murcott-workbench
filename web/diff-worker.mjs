import {diffPage, list} from "./model.mjs";

let cached;
function slice(data, msg) {
  const files = list(data.files), n = files.length;
  if (!n) return {protocol:data.protocol, base:data.base, cand:data.cand, truncated:data.truncated, count:0, names:[]};
  const index = Math.max(0, Math.min(n - 1,msg.index));
  const offset = Math.max(0, Math.min(Math.floor((n-1)/24)*24,msg.offset));
  const f = files[index], page = diffPage(f,msg.cursor);
  return {protocol:data.protocol,base:data.base,cand:data.cand,truncated:data.truncated,
    count:n,index,offset,names:files.slice(offset,offset+24).map(({path,status,adds,dels,binary})=>({path,status,adds,dels,binary})),
    file:{path:f.path,status:f.status,adds:f.adds,dels:f.dels,binary:f.binary,truncated:f.truncated},
    page};
}
self.onmessage = async ({data:m}) => {
  try {
    if (m.load) {
      const r = await fetch(m.url,{credentials:"same-origin",cache:"no-store",redirect:"error"});
      if (!r.ok) throw Object.assign(Error("http"),{status:r.status});
      const d = await r.json();
      if (d.protocol !== 1 || !Array.isArray(d.files)) throw Error("protocol");
      cached = {url:m.url,d};
    }
    if (cached?.url !== m.url) throw Error("no diff");
    self.postMessage({id:m.id,value:slice(cached.d,m)});
  } catch (err) { self.postMessage({id:m.id,error:true,status:err.status || 0}); }
};
