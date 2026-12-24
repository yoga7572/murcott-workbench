import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createRpcHost } from '../core/rpc/host.mjs'
import { getFallbackResult, isStreamRequest, methodName } from '../core/rpc/defaults.mjs'

test('defaults use exactly the last dot-separated name and ordered rules', () => {
  const cases = [
    ['status.get', undefined, null], ['host.wsl.isAvailable', {}, false],
    ['a.hasValue', 1, false], ['x.pathExists', {}, false], ['x.listAll', null, []],
    ['x.detectTools', undefined, []], ['x.previewPatch', undefined, { found: false, diff: {}, unsupportedKeys: [] }],
    ['x.getWorkerStatus', undefined, []], ['x.write', 'a', null], ['resize', 1, null],
    ['x.reportGeometry', {}, null], ['x.getZoomLevel', undefined, 0], ['x.getZoomLevel', [], 0],
    ['x.getZoomLevel', null, null], ['x.declarePendingPaneSerializer', undefined, 0],
    ['x.declarePendingPaneSerializer', [1], null], ['listAll.get', undefined, null],
    ['x.ListAll', undefined, null], ['orchestration.workerApprovalsSubscribe', undefined, null]
  ]
  for (const [method, params, expected] of cases) assert.deepEqual(getFallbackResult(method, params), expected, method)
  assert.equal(methodName('host.wsl.isAvailable'), 'isAvailable')
  assert.equal(isStreamRequest('host.onChange', false), true)
  assert.equal(isStreamRequest('orchestration.workerApprovalsSubscribe', true), true)
  assert.equal(isStreamRequest('orchestration.workerApprovalsSubscribe', false), false)
})
test('default stream stays silent and open while call answers with source default', async () => {
  const host = createRpcHost({ runtimeId: 'runtime' })
  const seen = []
  const c = host.connection({ sendText: s => seen.push(JSON.parse(s)), sendBinary() {}, close() {} })
  host.method('cancel', (id, ctx) => ctx.endSubscription(id))
  for (const req of [
    { id: 'a', method: 'orchestration.workerApprovalsSubscribe', stream: true },
    { id: 'b', method: 'host.onChange' },
    { id: 'c', method: 'host.wsl.isAvailable' },
  ]) await c.onText(JSON.stringify(req))
  assert.deepEqual(seen, [{ id: 'c', ok: true, result: false, _meta: { runtimeId: 'runtime', source: 'default' } }])
  await c.onText(JSON.stringify({ id: 'd', method: 'cancel', params: 'a' }))
  assert.deepEqual(seen.slice(1), [
    { id: 'a', ok: true, result: { type: 'end' }, _meta: { runtimeId: 'runtime', source: 'default' } },
    { id: 'd', ok: true, result: true, _meta: { runtimeId: 'runtime', source: 'real' } }
  ])
  c.onClose()
})
