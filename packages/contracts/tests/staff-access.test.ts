import { test } from 'node:test'
import assert from 'node:assert/strict'
import { STAFF_PERMISSION_CODES, type StaffChange, type StaffPermissionSource } from '../src'

test('staff permission codes are unique and super administration is a separate direct flag', () => {
  assert.equal(new Set(STAFF_PERMISSION_CODES).size,STAFF_PERMISSION_CODES.length)
  assert(STAFF_PERMISSION_CODES.includes('products-publish'))
  assert(!STAFF_PERMISSION_CODES.some(code => /super_admin|deny/.test(code)))
  const change: StaffChange = { action:'createRole',revision:'v1',role:{
    name:'Warehouse',description:'',permissions:['inventory'],subjects:[{type:'department',id:'0'}],
  } }
  const source: StaffPermissionSource = { type:'department',roleId:'r1',departmentId:'0',viaDepartmentId:'child' }
  assert.equal(change.role.subjects[0].id,source.departmentId)
})
