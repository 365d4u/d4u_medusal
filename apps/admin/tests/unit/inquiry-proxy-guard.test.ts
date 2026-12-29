import { test } from 'node:test'
import assert from 'node:assert/strict'
import { validateAdminProxyMethod, validateAdminProxySegments } from '../../src/lib/bff/proxy-guard.ts'

test('inquiry summary allows only the exact tracking GET',()=>{
  const path = ['tracking','inquiry-summary']
  const result = validateAdminProxySegments(path,'GET')
  assert.ok(result.ok)
  assert.equal(result.adminPath,'/admin/tracking/inquiry-summary')
  for (const method of ['GET','POST','PUT','DELETE'] as const)
    assert.equal(validateAdminProxyMethod(result.prefix,result.adminPath,method).ok,method==='GET')
  assert.equal(validateAdminProxySegments([...path,'detail'],'GET').ok,false)
})
