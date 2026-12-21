// Wire format 5. Key generation, enrollment UI and one-minute challenges belong
// to the authenticated host. This module never opens key files or signs events.
import { createHash, createPublicKey, verify } from 'node:crypto';

export const WIRE_VERSION = 5;
export const ident = x => typeof x === 'string' && /^[a-zA-Z0-9_.:-]{1,128}$/.test(x);
export const publicKeyOK = s => typeof s === 'string' && /^[A-Za-z0-9_-]{42}[AEIMQUYcgkosw048]$/.test(s);
const signatureOK = s => typeof s === 'string' && /^[A-Za-z0-9_-]{85}[AQgw]$/.test(s);
export const proofOK = s => s !== null && typeof s === 'object' && !Array.isArray(s) &&
  Object.keys(s).length === 2 && Object.hasOwn(s,'device') && Object.hasOwn(s,'value') &&
  ident(s.device) && signatureOK(s.value);

// The validated schema has only JSON scalars, arrays and fixed-field objects.
// Use sorted key/value pairs for objects (arrays retain order). Wire types
// are not interchangeable: the strict schema fixes each field's type.
export function ordered(x) {
  return Array.isArray(x) ? x.map(ordered) : x !== null && typeof x === 'object' ?
    Object.keys(x).sort().map(k => [k,ordered(x[k])]) : x;
}
export function signingDigest(project, owner, actor, command, device) {
  if (arguments.length !== 5 || ![project,owner,actor,device].every(ident))
    throw Error('explicit project, owner, actor and signing device required');
  const { sig: excluded, ...action } = command;
  // For a mandate the validated action includes trigger and expiresAt as
  // supplied. Neither field is inferred by the signer or by replay.
  const payload = ['herder.ledger.action',WIRE_VERSION,project,owner,actor,device,ordered(action)];
  return createHash('sha256').update(JSON.stringify(payload),'utf8').digest();
}
export function verifyDevice(publicKey, digest, signature) {
  if (!publicKeyOK(publicKey) || !signatureOK(signature)) return false;
  const key = createPublicKey({format:'jwk',key:{kty:'OKP',crv:'Ed25519',x:publicKey}});
  return verify(null,digest,key,Buffer.from(signature,'base64url'));
}
export const tier3 = c => ['device','rule','judge','mandate','revoke','grant','ungrant'].includes(c.kind) ||
  (c.kind === 'dispatch' && Object.hasOwn(c,'reuse'));
