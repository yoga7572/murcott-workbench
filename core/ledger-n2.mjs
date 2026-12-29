import { ident, proofOK, publicKeyOK, tier3, signingDigest } from './ledger-auth.mjs';

export const fields = {
  comment:['ref repo commit path lineNo text', 'rev gen job seat'],
  mandate:['ref trigger actions lines seats maxSeconds maxRounds maxUnits stop expiresAt'],
  revoke:['ref'], device:['op deviceId','publicKey'], flag:['ref status','cand text'],
  grant:['ref grantee'], ungrant:['ref grantee'],
  check:['rev gen job seat cand ref start','results reason']
};
const need = (ok, msg) => { if (!ok) throw Error(msg); };
const positive = x => Number.isSafeInteger(x) && x > 0;
const triggers = new Set(['candidate','receipt']);
const MAX_UTC_MILLIS = 8_640_000_000_000_000;
const actionKinds = new Set(['dispatch-review','run-check','advance-task']);
const nonempty = x => typeof x === 'string' && x.trim().length > 0;
const list = (xs, valid) => Array.isArray(xs) && xs.length > 0 &&
  Array.from(xs).every((x,i) => valid(x) && (i === 0 || xs[i-1] < x));

const commands = v => Array.isArray(v) && v.length > 0 && v.length <= 64 &&
  Array.from(v).every(s => nonempty(s) && s.length <= 32768);
const whole = x => Number.isSafeInteger(x) && x >= 0;
const RESULT = 'bytes,command,exit,ms,sha256,signal,tail,timeout';
const ran = r => r !== null && typeof r === 'object' && Object.keys(r).sort().join() === RESULT &&
  nonempty(r.command) && (r.exit === null || whole(r.exit)) && (r.signal === null || /^SIG[A-Z0-9]+$/.test(r.signal)) &&
  typeof r.timeout === 'boolean' && whole(r.ms) && whole(r.bytes) &&
  typeof r.tail === 'string' && r.tail.length <= 4000 && /^[a-f0-9]{64}$/.test(r.sha256);

// Return true for fields handled here, false for baseline scalar validation.
export function checkField(c,k) {
  const v = c[k];
  switch (k) {
    case 'sig': need(v === null || proofOK(v),'invalid signature envelope'); break;
    case 'lineNo': case 'maxSeconds': case 'maxRounds': case 'maxUnits':
      need(positive(v),'expected positive integer: '+k); break;
    case 'path':
      need(nonempty(v) && v.length <= 4096 && !/[\\:\x00-\x1f\x7f]/u.test(v) &&
        v.split('/').every(p => p && p !== '.' && p !== '..'),'expected relative path'); break;
    case 'commit': need(typeof v === 'string' && /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(v),'commit'); break;
    case 'seats': case 'lines': need(list(v,ident),'expected sorted distinct identifiers: '+k); break;
    case 'trigger': need(triggers.has(v),'unsupported mandate trigger'); break;
    case 'expiresAt':
      need(positive(v) && v <= MAX_UTC_MILLIS,'expiresAt must be positive UTC epoch milliseconds'); break;
    case 'actions': need(list(v,x=>actionKinds.has(x)),'unsupported or unordered mandate actions'); break;
    case 'stop': need(nonempty(v) && v.length <= 2048,'stop condition required'); break;
    case 'publicKey': need(publicKeyOK(v),'expected raw Ed25519 public key in base64url'); break;
    case 'status': need(v === 'open' || v === 'done','flag status'); break;
    case 'checks': need(commands(v),'expected 1 to 64 commands'); break;
    case 'results': need(Array.isArray(v) && v.length > 0 && Array.from(v).every(ran),'invalid check results'); break;
    case 'reason': need(['dirty','not_head','unreadable','released_by_older','commit_missing','host_error'].includes(v),'check reason'); break;
    case 'start': need(v === 'auto' || v === 'owner','check start'); break;
    default: return false;
  }
  return true;
}

export function registry(project,owner,verify) {
  const keys = new Map(); // An identifier, even revoked, can never be reused.
  function authorization(actor,c) {
    if (!tier3(c)) return null;
    need(actor === owner,'owner required');
    if (c.kind === 'device') {
      need(project !== null,'bound project required');
      need(c.op === 'add' || c.op === 'remove','device op');
      need((c.op === 'add') === Object.hasOwn(c,'publicKey'),'device key fields');
      if (c.op === 'add') {
        need(!keys.has(c.deviceId),'device id already used');
        need(![...keys.values()].some(k=>k.key === c.publicKey),'device key already used');
      } else {
        need(keys.get(c.deviceId)?.active,'unknown or inactive device');
        need([...keys.values()].filter(k=>k.active).length > 1,'cannot remove final device');
      }
    }
    const bootstrap = c.kind === 'device' && c.op === 'add' && keys.size === 0;
    if (keys.size === 0 && !bootstrap) {
      need(c.sig === null,'no registered signing device');
      return true; // unsigned fact, NEVER a device-confirmed authorization
    }
    need(project !== null && proofOK(c.sig),'active confirmation device signature required');
    const k = bootstrap && c.sig.device === c.deviceId ? {active:true,key:c.publicKey} : keys.get(c.sig.device);
    need(k?.active,'unknown or inactive signer');
    const digest = signingDigest(project,owner,actor,c,c.sig.device);
    need(verify(k.key,digest,c.sig.value) === true,'invalid device signature');
    return false;
  }
  function apply(c) {
    if (c.kind !== 'device') return;
    if (c.op === 'add') keys.set(c.deviceId,{key:c.publicKey,active:true});
    else keys.get(c.deviceId).active = false;
  }
  return {authorization, apply, inventory:()=>[...keys].map(([deviceId,k])=>({deviceId,active:k.active}))};
}

export function newPolicy() {
  return { mandates:new Map(), flags:new Map(), access:new Map() };
}
const original = c => ['say','reply','ask','rule','dispatch','candidate','receipt','counter','judge','comment'].includes(c.kind);
export function applyPolicy(t,c,actor,owner,ref) {
  if (!['mandate','revoke','flag','grant','ungrant'].includes(c.kind)) return;
  need(actor === owner,'owner required');
  const parent = ref(c.ref);
  switch(c.kind) {
    case 'mandate':
      t.mandates.set(c.id,true); break;
    case 'revoke':
      need(parent.kind === 'mandate' && t.mandates.get(c.ref) === true,'no active mandate');
      t.mandates.set(c.ref,false); break;
    case 'flag':
      // A task counterexample is open at birth. Its resolution is one owner event,
      // including the reason and the candidate examined, never a pair of writes.
      if (c.cand !== undefined || c.text !== undefined) {
        need(parent.kind === 'counter' && c.status === 'done' && t.flags.get(c.ref) !== 'done' &&
          t.candidates.has(c.cand) && nonempty(c.text), 'invalid counterexample resolution');
      } else {
        need(c.status === 'open' ? t.flags.get(c.ref) !== 'open' : t.flags.get(c.ref) === 'open','not a flag transition');
      }
      t.flags.set(c.ref,c.status); break;
    case 'grant': case 'ungrant': {
      need(original(parent) && c.grantee !== owner,'expected an original and a non-owner reader');
      if (!t.access.has(c.grantee)) t.access.set(c.grantee,new Map());
      const rights = t.access.get(c.grantee), allow = c.kind === 'grant';
      need(rights.get(c.ref) !== allow,'duplicate access transition');
      rights.set(c.ref,allow); break;
    }
  }
}
// `check` carries output of the candidate's own code under the owner's name, so
// no seat is shown it: there it could pass for the owner's words.
export const administrative = kind => ['device','mandate','revoke','flag','grant','ungrant','check'].includes(kind);
export function summary(history,inventory,isOwner) {
  // Only filtered records feed summaries. Never expose a hidden id or derived
  // grant/mandate to another reviewer through an unfiltered secondary map.
  const n = {comments:[], devices:[], mandates:[], flags:[], access:[]};
  const ma = new Map(), flags = new Map(), grants = new Map();
  for(const {command:c,unsigned} of history) {
    if(c.kind === 'comment') n.comments.push(c.id);
    if(!isOwner) continue;
    switch(c.kind) {
      case 'mandate': {
        // active is a historical revocation flag, not wall-clock eligibility.
        const item={id:c.id,active:true,unsigned,ref:c.ref,trigger:c.trigger,expiresAt:c.expiresAt,
          actions:c.actions,lines:c.lines,seats:c.seats,maxSeconds:c.maxSeconds,maxRounds:c.maxRounds,
          maxUnits:c.maxUnits,stop:c.stop};
        ma.set(c.id,item); break;
      }
      case 'revoke': if(ma.has(c.ref)) ma.get(c.ref).active=false; break;
      case 'flag': flags.set(c.ref,{ref:c.ref,status:c.status,event:c.id}); break;
      case 'grant': case 'ungrant':
        grants.set(JSON.stringify([c.ref,c.grantee]),{ref:c.ref,grantee:c.grantee,allow:c.kind === 'grant',event:c.id});
        break;
    }
  }
  if(isOwner) Object.assign(n,{devices:inventory(),mandates:[...ma.values()],flags:[...flags.values()],access:[...grants.values()]});
  return n;
}
