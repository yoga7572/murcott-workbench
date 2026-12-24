// A startMurcottd test that fails partway must not leave latches closed: later tests in the worker would wait 10 s.
import { afterEach } from 'vitest'
import { _resetMurcottdFeatureReadinessForTests } from '../../../../src/main/runtime/rpc/startup/murcottd-readiness'

afterEach(() => {
  _resetMurcottdFeatureReadinessForTests()
})
