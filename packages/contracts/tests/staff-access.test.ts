import { test } from 'node:test'
import assert from 'node:assert/strict'
import { customOrderCapabilities, STAFF_PERMISSION_CODES, type StaffChange, type StaffPermissionSource } from '../src'

test('staff permission codes are unique and super administration is a separate direct flag', () => {
  assert.equal(new Set(STAFF_PERMISSION_CODES).size,STAFF_PERMISSION_CODES.length)
  assert.equal(STAFF_PERMISSION_CODES.length,38)
  assert(STAFF_PERMISSION_CODES.includes('for-you-select'))
  assert(STAFF_PERMISSION_CODES.includes('for-you-manage'))
  assert(STAFF_PERMISSION_CODES.includes('promotions'))
  assert(STAFF_PERMISSION_CODES.includes('products-publish'))
  assert(STAFF_PERMISSION_CODES.includes('pay-cli-read'))
  assert(STAFF_PERMISSION_CODES.includes('pay-cli-create'))
  assert(STAFF_PERMISSION_CODES.includes('pay-cli-manage'))
  assert(!STAFF_PERMISSION_CODES.some(code => /super_admin|deny/.test(code)))
  const change: StaffChange = { action:'createRole',revision:'v1',role:{
    name:'Warehouse',description:'',permissions:['inventory'],subjects:[{type:'department',id:'0'}],
  } }
  const source: StaffPermissionSource = { type:'department',roleId:'r1',departmentId:'0',viaDepartmentId:'child' }
  assert.equal(change.role.subjects[0].id,source.departmentId)
})

test('custom order duties delegate stage 4 to custom admin and keep payment exemptions separate', () => {
  const combined = customOrderCapabilities(false,'finance',true)
  assert.deepEqual(combined, {
    can_override_stage_1_to_3:true, can_override_stage_4:false,
    can_exempt_ocean:false, can_finance:true, can_admin:false,
  })
  assert.deepEqual(customOrderCapabilities(false,'admin'),{...combined,can_admin:true,can_override_stage_4:true})
  assert.equal(customOrderCapabilities(false,'admin',false,true).can_exempt_ocean,true)
  assert.ok(Object.values(customOrderCapabilities(true,'staff')).every(Boolean))
})
