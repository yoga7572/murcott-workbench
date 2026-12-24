// The last dot-delimited component is the member name; matching is case-sensitive.
// A suffix "Subscribe" is not special: those requests carry stream:true.
export const methodName = method => method.split('.').at(-1)
export const isStreamRequest = (method, stream) => stream === true || methodName(method).startsWith('on')

export function getFallbackResult(method, params) {
  const name = methodName(method)
  if (name.startsWith('is') || name.startsWith('has') || name === 'pathExists') return false
  if (name.startsWith('list') || name.startsWith('detect')) return []
  if (name.startsWith('preview')) return { found: false, diff: {}, unsupportedKeys: [] }
  if (name.startsWith('get') && name.endsWith('Status')) return []
  if (name === 'write' || name === 'resize' || name === 'reportGeometry') return null
  const noArgs = params === undefined || (Array.isArray(params) && params.length === 0)
  if (noArgs && (name === 'getZoomLevel' || name === 'declarePendingPaneSerializer')) return 0
  // JSON cannot represent undefined; preserve the result field.
  return null
}
