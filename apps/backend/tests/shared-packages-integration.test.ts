import { test } from 'node:test'
import assert from 'node:assert/strict'
import { POLICY_B_DEFAULT, assertThresholdPolicyTemplate } from '../src/shared/contracts'
import { computeStageThresholds } from '../src/shared/customization-core'

test('backend loads the shipped contracts and evaluates their policy in the shared core', () => {
  const policy = assertThresholdPolicyTemplate(POLICY_B_DEFAULT)
  assert.deepEqual(computeStageThresholds(150_000, 3_500, policy).stages, {
    1: 10_000, 2: 40_000, 3: 85_000, 4: 153_500,
  })
})
