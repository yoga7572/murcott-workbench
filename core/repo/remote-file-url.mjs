// Public forge file links, from local evidence only. Never use a remote's credentials or ask it for refs.
import { RpcError } from '../rpc/host.mjs'
import { relativePath } from './paths.mjs'

const hosts = new Map([
  ['github.com', 'github.com'], ['ssh.github.com', 'github.com'],
  ['gitlab.com', 'gitlab.com'], ['altssh.gitlab.com', 'gitlab.com'],
  ['bitbucket.org', 'bitbucket.org'], ['ssh.bitbucket.org', 'bitbucket.org'], ['altssh.bitbucket.org', 'bitbucket.org']
])
const shortcuts = new Map([['github', 'github.com'], ['gitlab', 'gitlab.com'], ['bitbucket', 'bitbucket.org']])
const probes = ['refs/remotes/origin/main', 'refs/remotes/origin/master', 'refs/heads/main', 'refs/heads/master']

function hostedRemote(address) {
  const text = address.trim().replace(/^git\+/i, '')
  let host, pathname
  const shorthand = /^([a-z]+):([^/].+)$/i.exec(text)
  if (shorthand) {
    host = shortcuts.get(shorthand[1].toLowerCase()); pathname = shorthand[2]
  } else if (/^[a-z][a-z0-9+.-]*:\/\//i.test(text)) {
    try {
      if (!/^(?:git|http|https|ssh):\/\//i.test(text) || /[\x00-\x1f\x7f]/.test(text)) return null
      const url = new URL(text)
      host = hosts.get(url.hostname.toLowerCase())
      // URL normalizes dot components and backslashes. Validate the original path before that can hide them.
      const raw = /^[a-z][a-z0-9+.-]*:\/\/([^/?#]*)([^?#]*)/i.exec(text)
      if (!raw || raw[1].includes('\\')) return null
      pathname = raw[2]
    } catch { return null }
  } else {
    const scp = /^(?:[^@/:]+@)?([^:\s/]+):([^\s]+)$/.exec(text)
    if (scp) { host = hosts.get(scp[1].toLowerCase()); pathname = scp[2] }
  }
  if (!host || !pathname) return null
  const parts = pathname.replace(/^\/+|\/+$/g, '').replace(/\.git$/i, '').split('/').filter(Boolean)
  if (parts.length < 2) return null
  try {
    const decoded = parts.map(part => {
      try { return decodeURIComponent(part) } catch { return part }
    })
    if (decoded.some(part => part === '.' || part === '..' || /[@:?#\\/\s\p{Cc}]/u.test(part))) return null
    return { host, repo: decoded.map(encodeURIComponent).join('/') }
  } catch { return null }
}

function fetchUrls(stdout, checkpoint) {
  const result = new Map()
  for (const line of stdout.split('\n')) {
    checkpoint()
    const match = /^([^\t]+)\t(.*) \(fetch\)(?: \[[^\]]*\])?$/.exec(line)
    if (match && !result.has(match[1])) result.set(match[1], hostedRemote(match[2]))
  }
  return result
}
function matchPattern(pattern, ref) {
  const star = pattern.indexOf('*')
  if (star < 0) return pattern === ref ? '' : null
  if (star !== pattern.lastIndexOf('*')) return null
  const prefix = pattern.slice(0, star), suffix = pattern.slice(star + 1)
  return ref.startsWith(prefix) && ref.endsWith(suffix) && ref.length >= prefix.length + suffix.length
    ? ref.slice(prefix.length, ref.length - suffix.length) : null
}
function sourcesFor(specs, ref, checkpoint) {
  const sources = new Set()
  for (const spec of specs) {
    checkpoint()
    const [source, destination, extra] = spec.replace(/^\+/, '').split(':')
    if (extra !== undefined || !source.startsWith('refs/') || !destination || source.includes('*') !== destination.includes('*')) continue
    const capture = matchPattern(destination, ref)
    if (capture !== null) {
      const resolved = source.replace('*', () => capture)
      if (!resolved.includes('*')) sources.add(resolved)
    }
  }
  return [...sources].filter(source => !specs.some(spec => {
    checkpoint()
    return spec.startsWith('^') && matchPattern(spec.slice(1), source) !== null
  }))
}
const exactPattern = ref => ref.slice(0, -1) + '[' + ref.slice(-1) + ']'
const branchName = ref => ref?.startsWith('refs/heads/') ? ref.slice('refs/heads/'.length) : null

async function remoteTarget(git, root, signal) {
  const deadline = performance.now() + 5000
  const cancelled = () => {
    if (signal?.aborted) throw new RpcError('cancelled', 'Cancelled')
  }
  const expired = Symbol('deadline')
  const checkpoint = () => {
    cancelled()
    if (performance.now() >= deadline) throw expired
  }
  const run = async args => {
    checkpoint()
    const timeout = Math.floor(deadline - performance.now())
    if (timeout <= 0) throw expired
    try {
      const answer = await git(root, args, { timeout, signal })
      checkpoint()
      return answer.code === 0 ? answer.stdout : ''
    } catch (error) {
      cancelled()
      if (error === expired) throw error
      return ''
    }
  }
  let weaker = null
  try {
    const urls = fetchUrls(await run(['remote', '-v']), checkpoint)
    if (![...urls.values()].some(Boolean)) return null
    const mappings = new Map()
    for (const record of (await run(['config', '--null', '--get-regexp', '^remote\\..*\\.fetch$'])).split('\0')) {
      checkpoint()
      const separator = record.indexOf('\n'), remote = /^remote\.(.*)\.fetch$/.exec(record.slice(0, separator))?.[1]
      if (separator < 0 || !remote) continue
      if (!mappings.has(remote)) mappings.set(remote, [])
      mappings.get(remote).push(record.slice(separator + 1))
    }

    const refs = new Map()
    const owners = ref => {
      const matches = []
      for (const [remote, specs] of mappings) {
        checkpoint()
        for (const source of sourcesFor(specs, ref, checkpoint)) {
          matches.push({ remote, source })
          if (matches.length > 1) return matches
        }
      }
      return matches
    }
    const target = (remote, ref, trackingRef) => {
      const hosted = urls.get(remote)
      if (!hosted || !ref) return null
      if (hosted.host === 'bitbucket.org' && ref.includes('/')) {
        const sha = refs.get(trackingRef)?.objectName
        return sha ? { ...hosted, ref: sha, at: ref } : null
      }
      return { ...hosted, ref }
    }
    const mappedTarget = (ref, remote) => {
      const matches = owners(ref), match = matches.length === 1 && matches[0]
      if (!match || match.remote !== remote) return null
      return target(remote, branchName(match.source), ref)
    }
    const sha = (await run(['rev-parse', '--verify', 'HEAD^{commit}'])).trim()
    if (!sha) return null
    const branch = (await run(['symbolic-ref', '--quiet', 'HEAD'])).trim()
    const readExact = async candidates => {
      const requested = new Set(candidates.filter(ref => ref && !refs.has(ref)))
      if (!requested.size) return
      const output = await run(['for-each-ref',
        '--format=%(refname)%00%(symref)%00%(upstream:remotename)%00%(upstream:remoteref)%00%(upstream)%00%(objectname)',
        ...[...requested].map(exactPattern)])
      for (const row of output.trimEnd().split('\n')) {
        checkpoint()
        const [ref, symref, upstreamRemote, upstreamSource, upstreamRef, objectName] = row.split('\0')
        if (requested.has(ref)) refs.set(ref, { symref, upstreamRemote, upstreamSource, upstreamRef, objectName })
      }
    }
    const defaults = [...urls].filter(([, hosted]) => hosted).map(([remote]) => `refs/remotes/${remote}/HEAD`)
    await readExact([branch, ...defaults, ...probes])
    const { upstreamRemote = '', upstreamSource = '', upstreamRef = '' } = refs.get(branch) ?? {}
    const preference = [...new Set([upstreamRemote, 'origin', ...urls.keys()])]
    const fallback = () => {
      if (upstreamRemote !== '.' && refs.has(upstreamRef) && branchName(upstreamSource)) {
        const upstream = mappedTarget(upstreamRef, upstreamRemote)
        if (upstream) return upstream
      }
      for (const remote of ['origin', ...preference.filter(name => name !== 'origin')]) {
        checkpoint()
        const symbolic = refs.get(`refs/remotes/${remote}/HEAD`)?.symref
        const byHead = symbolic && refs.has(symbolic) && mappedTarget(symbolic, remote)
        if (byHead) return byHead
        if (remote !== 'origin') continue
        const ordinary = mappings.get(remote)?.filter(spec => !spec.startsWith('^'))
        if (ordinary?.length !== 1 || ordinary[0].replace(/^\+/, '') !== 'refs/heads/*:refs/remotes/origin/*') continue
        for (const ref of probes) {
          checkpoint()
          if (!refs.has(ref)) continue
          const selected = mappedTarget(ref.replace('refs/heads/', 'refs/remotes/origin/'), remote)
          if (selected) return selected
        }
      }
      return null
    }
    weaker = fallback()
    await readExact([upstreamRef, ...defaults.map(ref => refs.get(ref)?.symref)])
    weaker = fallback() || weaker
    const destinations = new Set()
    for (const specs of mappings.values()) {
      for (const spec of specs) {
        checkpoint()
        const destination = spec.replace(/^\+/, '').split(':')[1]
        if (!destination?.startsWith('refs/')) continue
        const star = destination.indexOf('*')
        // Git wildcards do not span slashes; a refspec's wildcard can.
        destinations.add(star === -1 ? exactPattern(destination) : destination.slice(0, destination.lastIndexOf('/', star) + 1))
      }
    }
    if (!destinations.size) return weaker
    const containing = await run(['for-each-ref', `--contains=${sha}`, '--format=%(refname)%00%(symref)', ...destinations])
    const published = new Set()
    for (const row of containing.trimEnd().split('\n')) {
      checkpoint()
      const [ref, symbolic] = row.split('\0')
      if (!ref || symbolic) continue
      const matches = owners(ref)
      if (matches.length === 1 && branchName(matches[0].source) && urls.get(matches[0].remote)) published.add(matches[0].remote)
    }
    const remote = preference.find(name => published.has(name))
    return remote ? target(remote, sha) : weaker
  } catch (error) {
    cancelled()
    if (error === expired) return weaker
    throw error
  }
}

export async function remoteFileUrl(git, root, p, { signal }) {
  const file = relativePath(p.relativePath)
  const valid = value => Number.isInteger(value) && value >= 1
  if (!valid(p.line) || (p.endLine !== undefined && !valid(p.endLine))) throw new RpcError('invalid_argument', 'Invalid line')
  const target = await remoteTarget(git, root, signal)
  if (!target) return null
  const { host, repo, ref, at } = target
  const end = p.endLine > p.line ? p.endLine : undefined
  const filePath = file.split('/').map(encodeURIComponent).join('/')
  const base = `https://${host}/${repo}`
  const suffix = `${encodeURIComponent(ref)}/${filePath}`
  if (host === 'github.com') return `${base}/blob/${suffix}#L${p.line}${end === undefined ? '' : '-L' + end}`
  if (host === 'gitlab.com') return `${base}/-/blob/${suffix}#L${p.line}${end === undefined ? '' : '-' + end}`
  const fragment = encodeURIComponent(file.split('/').at(-1) + '-' + p.line)
  return `${base}/src/${suffix}${at ? '?at=' + encodeURIComponent(at) : ''}#${fragment}${end === undefined ? '' : ':' + end}`
}
