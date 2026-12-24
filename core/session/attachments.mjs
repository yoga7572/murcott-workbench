// Pictures and files the person puts into a chat. Their bytes are kept in the host's own folder, and the
// CLI is told where. In its input line a CLI takes `@"/path"` for a file to read with the message, a picture
// included (seen with Claude Code 2.1.358); the text stays what was typed, so its receipt can be matched.
import { randomUUID } from 'node:crypto'
import { lstatSync, mkdirSync, readFileSync, realpathSync, renameSync, writeFileSync } from 'node:fs'
import { basename, dirname, join, resolve, sep } from 'node:path'
import { RpcError } from '../rpc/host.mjs'

// The page knows a stored file by the name of this folder.
export const FOLDER = 'agent-session-attachments'
const MAX = 50 * 1024 * 1024, PICTURE = 20 * 1024 * 1024, AT_ONCE = 8, IDLE = 5 * 60_000
const KINDS = [['png','image/png',b => b.subarray(0,8).equals(Buffer.from('89504e470d0a1a0a','hex'))],
  ['jpg','image/jpeg',b => b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff],
  ['gif','image/gif',b => /^GIF8[79]a/.test(b.toString('latin1',0,6))],
  ['webp','image/webp',b => b.toString('latin1',0,4) === 'RIFF' && b.toString('latin1',8,12) === 'WEBP']]
const kindOf = b => KINDS.find(k => k[2](b))
const refuse = words => { throw new RpcError('invalid_argument',words) }
const base64 = v => typeof v === 'string' && v.length % 4 !== 1 && /^[A-Za-z0-9+/]*={0,2}$/.test(v)
const whole = n => Number.isSafeInteger(n) && n >= 0
// What stays of a name is safe to type into a terminal and between quotes.
function plain(name) {
  const text = basename(String(name)).normalize('NFC').replace(/[^\p{L}\p{N}._-]+/gu,'-').replace(/^[.-]+/,'')
  const dot = text.lastIndexOf('.'), end = dot > 0 && text.length - dot <= 12 ? text.slice(dot) : ''
  let head = text.slice(0,text.length - end.length)
  while (Buffer.byteLength(head + end) > 200) head = [...head].slice(0,-1).join('')
  return head + end || 'file'
}

export function openAttachments(stateDir,{ after = (ms,fn) => { const t = setTimeout(fn,ms); t.unref?.(); return () => clearTimeout(t) } } = {}) {
  const dir = join(resolve(stateDir),FOLDER), uploads = new Map()
  mkdirSync(dir,{ recursive: true, mode: 0o700 })
  const root = realpathSync(dir)

  function keep(name,bytes) {
    const id = randomUUID(), place = join(dir,id), part = join(dir,id + '.part')
    mkdirSync(part,{ mode: 0o700 })
    writeFileSync(join(part,plain(name)),bytes,{ flag: 'wx', mode: 0o600 })
    renameSync(part,place)
    return join(place,plain(name))
  }
  // A path of ours: <folder>/<upload>/<file>, and really there. A link in it would lead somewhere else.
  function holds(path) {
    try {
      return typeof path === 'string' && resolve(path) === path && dirname(dirname(path)) === dir &&
        lstatSync(path).isFile() && realpathSync(path) === join(root,basename(dirname(path)),basename(path))
    } catch { return false }
  }
  function begin(kind,size,name) {
    if (uploads.size >= AT_ONCE) refuse('Too many files are being added at once. Wait for one to finish.')
    const id = randomUUID(), u = { kind, size, name, got: 0, parts: [], stop: null }
    uploads.set(id,u); touch(id,u)
    return { uploadId: id }
  }
  function touch(id,u) { u.stop?.(); u.stop = after(IDLE,() => uploads.delete(id)) }
  function of(id,kind) {
    const u = uploads.get(id)
    if (u?.kind !== kind) refuse('This upload is over. Add the file again.')
    return u
  }
  function drop(id) { uploads.get(id)?.stop?.(); uploads.delete(id) }
  function add(id,u,offset,part,length) {
    if (offset !== u.got) refuse('A piece of the file came out of order. Add the file again.')
    if (u.got + length > u.size) refuse('The file is larger than was announced. Add it again.')
    u.parts.push(part); u.got += length; touch(id,u)
    return u.got
  }
  function finish(id,u,make) {
    try {
      if (u.got !== u.size) refuse('The file did not arrive whole. Add it again.')
      return make()
    } finally { drop(id) }
  }
  function picture(bytes,name) {
    if (bytes.length > PICTURE) refuse('This picture is larger than 20 MB.')
    const kind = kindOf(bytes)
    if (!kind) refuse('Only PNG, JPEG, GIF and WebP pictures can be given to the CLI.')
    // The CLI goes by the ending.
    return keep(plain(name || 'pasted').replace(/\.[^.]*$/,'') + '.' + kind[0],bytes)
  }
  const here = p => { if (p.connectionId != null) refuse('This host keeps no files on other computers.') }

  const calls = {
    'clipboard.startImageUpload': p => {
      here(p)
      if (!whole(p.expectedBase64Length) || p.fileName !== undefined && typeof p.fileName !== 'string') refuse('Invalid upload')
      if (p.expectedBase64Length > Math.ceil(PICTURE / 3) * 4) refuse('This picture is larger than 20 MB.')
      return begin('clipboard',p.expectedBase64Length,p.fileName)
    },
    'clipboard.appendImageUploadChunk': p => {
      if (!base64(p.contentBase64)) refuse('Invalid upload')
      return { receivedBase64Length: add(p.uploadId,of(p.uploadId,'clipboard'),p.offset,p.contentBase64,p.contentBase64.length) }
    },
    'clipboard.commitImageUpload': p => {
      const u = of(p.uploadId,'clipboard')
      return finish(p.uploadId,u,() => picture(Buffer.from(u.parts.join(''),'base64'),u.name))
    },
    'clipboard.abortImageUpload': p => { drop(p.uploadId); return { aborted: true } },
    'clipboard.saveImageAsTempFile': p => {
      here(p)
      if (!base64(p.contentBase64)) refuse('Invalid upload')
      return picture(Buffer.from(p.contentBase64,'base64'))
    },
    'agentSessionAttachment.uploadStart': p => {
      if (typeof p.name !== 'string' || !p.name || !whole(p.byteLength) || (p.sessionId === undefined) === (p.item === undefined)) refuse('Invalid upload')
      if (p.byteLength > MAX) refuse('This file is larger than 50 MB.')
      return begin('file',p.byteLength,p.name)
    },
    'agentSessionAttachment.uploadAppend': p => {
      if (!base64(p.contentBase64)) refuse('Invalid upload')
      const bytes = Buffer.from(p.contentBase64,'base64')
      return { receivedBytes: add(p.uploadId,of(p.uploadId,'file'),p.offset,bytes,bytes.length) }
    },
    'agentSessionAttachment.uploadCommit': p => {
      const u = of(p.uploadId,'file')
      return finish(p.uploadId,u,() => {
        const path = keep(u.name,Buffer.concat(u.parts))
        return { path, name: basename(path), byteLength: u.size }
      })
    },
    'agentSessionAttachment.uploadAbort': p => { drop(p.uploadId); return { aborted: true } },
    'agentSessionAttachment.read': p => {
      if (!holds(p.path)) refuse('This file is not among the attachments of this host, or is gone.')
      if (lstatSync(p.path).size > PICTURE) refuse('file_too_large')
      const bytes = readFileSync(p.path), kind = kindOf(bytes)
      if (kind) return { content: bytes.toString('base64'), isBinary: true, isImage: true, mimeType: kind[1] }
      return bytes.includes(0) ? { content: '', isBinary: true } : { content: bytes.toString('utf8'), isBinary: false }
    },
    'agentSessionAttachment.readTextChunk': () => refuse('This host does not read attachments in pieces.')
  }

  const mention = path => `@"${path}"`
  return {
    holds,
    // Without words after it, the list of files the CLI offers while one types `@` would take the Enter.
    join: (paths,words) => paths.map(mention).join('\n') + (words.trim() ? '\n' + words : ' '),
    split(text) {
      const images = []
      for (let m; (m = /^@"([^"\n]+)"(?:\s|$)/.exec(text)) && dirname(dirname(m[1])) === dir;) {
        images.push(m[1]); text = text.slice(m[0].length)
      }
      return { images, rest: text }
    },
    register(host) {
      for (const [name,run] of Object.entries(calls)) host.method(name,p => {
        if (p === null || typeof p !== 'object' || Array.isArray(p)) refuse('Invalid upload')
        return run(p)
      })
    },
    close() { for (const id of [...uploads.keys()]) drop(id) }
  }
}
