import {diffPage, placeNote, placeSpot, spotsOf, list} from "./model.mjs";
import {marker} from "./highlight.mjs";

// One submitted change at a time. Its address names the commit, so what was worked out for it stays true.
let cached = null;
const remember = (map, k, make) => { if (!map.has(k)) map.set(k, make()); return map.get(k); };
function coloured(file, page, [h, i]) {
  const mark = remember(cached.marks, file.path, () => marker(file));
  if (i === -1) h--;
  return page.rows.map(r => { if (r.header !== undefined) { h++; i = 0; return {...r, h}; } return {...r, h, m: mark(h, i++)}; });
}
function slice(data, msg) {
  const files = list(data.files), n = files.length;
  const places = Object.fromEntries(list(msg.notes).map(x => [x.id, remember(cached.places, JSON.stringify([x.path, x.line]), () => placeNote(files, x))]));
  if (!n) return {protocol:data.protocol, base:data.base, cand:data.cand, truncated:data.truncated, count:0, names:[], places, spots:[]};
  const spots = cached.spots ??= spotsOf(files), spot = Number.isInteger(msg.spot) ? spots[msg.spot] : null;
  // Asked for a place, the answer says which file and page it is on.
  const cursors = spot ? placeSpot(files, spot) : null, cursor = cursors?.at(-1) ?? msg.cursor;
  const index = Math.max(0, Math.min(n - 1,spot?.f ?? msg.index));
  const offset = Math.max(0, Math.min(Math.floor((n-1)/24)*24,spot ? Math.floor(spot.f/24)*24 : msg.offset));
  const f = files[index], page = diffPage(f,cursor);
  return {protocol:data.protocol,base:data.base,cand:data.cand,truncated:data.truncated,places,spots,cursors,
    count:n,index,offset,names:files.slice(offset,offset+24).map(({path,status,adds,dels,binary})=>({path,status,adds,dels,binary})),
    file:{path:f.path,status:f.status,adds:f.adds,dels:f.dels,binary:f.binary,truncated:f.truncated},
    page:{...page,rows:coloured(f,page,cursor)}};
}
self.onmessage = async ({data:m}) => {
  try {
    if (m.load) {
      const r = await fetch(m.url,{credentials:"same-origin",cache:"no-store",redirect:"error"});
      if (!r.ok) throw Object.assign(Error("http"),{status:r.status});
      const text = await r.text();
      if (cached?.url !== m.url || cached.text !== text) {
        const d = JSON.parse(text);
        if (d.protocol !== 1 || !Array.isArray(d.files)) throw Error("protocol");
        cached = {url:m.url,text,d,marks:new Map(),places:new Map()};
      }
    }
    if (cached?.url !== m.url) throw Error("no diff");
    self.postMessage({id:m.id,value:slice(cached.d,m)});
  } catch (err) { self.postMessage({id:m.id,error:true,status:err.status || 0}); }
};
