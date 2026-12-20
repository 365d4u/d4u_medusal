import assert from 'node:assert/strict'
import { readdirSync, readFileSync, statSync } from 'node:fs'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

import { validateAdminProxySegments } from '../../src/lib/bff/proxy-guard.ts'
import {
  STAFF_PERMISSION_CODES,
  buildDeleteRoleBody,
  buildPreviewPayload,
  buildSaveEmployeeBody,
  buildSaveRoleBody,
  collectDepartmentIds,
  computeCooldownRemainingSeconds,
  dedupeRoleSubjects,
  employeeMatchesDepartment,
  filterDepartmentTree,
  flattenDepartmentMap,
  formatPermissionSourceBadge,
  formatStaffAccessError,
  getEmployeeInheritedRoles,
  getInitials,
  getPermissionLabel,
  groupPermissionCodes,
  isEmployeeDraftDirty,
  isRoleDraftDirty,
  StaffAccessApiError,
  validateEmployeeDraft,
  validateRoleDraft,
  type StaffDepartmentNode,
  type StaffEmployee,
  type StaffRole,
} from '../../src/lib/staff-access-api.ts'

const THIS_DIR = path.dirname(fileURLToPath(import.meta.url))
const ADMIN_SRC_DIR = path.resolve(THIS_DIR, '../../src')
const REPO_ROOT = path.resolve(THIS_DIR, '../../../..')

function collectTsFiles(dir: string): string[] {
  const out: string[] = []
  for (const entry of readdirSync(dir)) {
    const full = path.join(dir, entry)
    const st = statSync(full)
    if (st.isDirectory()) out.push(...collectTsFiles(full))
    else if (/\.(ts|tsx)$/.test(entry)) out.push(full)
  }
  return out
}

const sampleDepartments: StaffDepartmentNode[] = [
  {
    id: '0',
    name: '365D 总部',
    parentId: null,
    directMemberCount: 1,
    totalMemberCount: 6,
    children: [
      {
        id: 'dept_ops',
        name: '运营中心',
        parentId: '0',
        directMemberCount: 2,
        totalMemberCount: 4,
        children: [
          {
            id: 'dept_custom',
            name: '定制顾问组',
            parentId: 'dept_ops',
            directMemberCount: 2,
            totalMemberCount: 2,
            children: [],
          },
          {
            id: 'dept_empty',
            name: '筹备新业务组',
            parentId: 'dept_ops',
            directMemberCount: 0,
            totalMemberCount: 0,
            children: [],
          },
        ],
      },
      {
        id: 'dept_fin',
        name: '财务部',
        parentId: '0',
        directMemberCount: 1,
        totalMemberCount: 1,
        children: [],
      },
    ],
  },
]

test('Wave 1 contract parity: STAFF_PERMISSION_CODES matches packages/contracts/src/staff-access.ts', () => {
  const contractPath = path.join(REPO_ROOT, 'packages/contracts/src/staff-access.ts')
  const contractSrc = readFileSync(contractPath, 'utf8')
  assert.equal(STAFF_PERMISSION_CODES.length, 16)
  for (const code of STAFF_PERMISSION_CODES) {
    assert.ok(
      contractSrc.includes(`'${code}'`),
      `Expected permission code ${code} to match packages/contracts/src/staff-access.ts`
    )
    assert.notEqual(getPermissionLabel(code, 'zh-CN'), code)
    assert.notEqual(getPermissionLabel(code, 'en'), code)
  }
  const grouped = groupPermissionCodes(STAFF_PERMISSION_CODES)
  const totalGrouped = grouped.reduce((sum, g) => sum + g.items.length, 0)
  assert.equal(totalGrouped, 16)
})

test('BFF proxy guard allowlists every Wave 1 staff-access route', () => {
  const paths: string[][] = [
    ['staff-access', 'directory'],
    ['staff-access', 'directory', 'sync'],
    ['staff-access', 'roles'],
    ['staff-access', 'roles', 'role_ops_01'],
    ['staff-access', 'employees'],
    ['staff-access', 'employees', 'detail'],
    ['staff-access', 'employees', 'revoke'],
    ['staff-access', 'preview'],
  ]
  for (const segs of paths) {
    const res = validateAdminProxySegments(segs)
    assert.equal(res.ok, true, `Expected ${segs.join('/')} to pass proxy guard`)
    if (res.ok) {
      assert.equal(res.prefix, 'staff-access')
      assert.equal(res.adminPath, `/admin/${segs.join('/')}`)
    }
  }
})

test('Department tree handles string root ID "0", empty departments, search expansion, and cycles safely', () => {
  const map = flattenDepartmentMap(sampleDepartments)
  assert.equal(map.has('0'), true)
  assert.equal(map.has('dept_empty'), true)
  assert.equal(map.get('dept_empty')?.totalMemberCount, 0)
  assert.deepEqual(collectDepartmentIds(sampleDepartments), [
    '0',
    'dept_ops',
    'dept_custom',
    'dept_empty',
    'dept_fin',
  ])

  const filtered = filterDepartmentTree(sampleDepartments, '定制顾问')
  assert.equal(filtered.nodes.length, 1)
  assert.equal(filtered.expandedIds.has('0'), true)
  assert.equal(filtered.expandedIds.has('dept_ops'), true)

  // Cycle safety check
  const cyclic: StaffDepartmentNode = {
    id: 'cyc_a',
    name: 'A',
    parentId: null,
    directMemberCount: 0,
    totalMemberCount: 0,
    children: [],
  }
  cyclic.children.push(cyclic)
  assert.equal(flattenDepartmentMap([cyclic]).size, 1)

  assert.equal(
    employeeMatchesDepartment(
      { departmentIds: ['dept_custom'], ancestorDepartmentIds: ['dept_ops', '0'] },
      '0'
    ),
    true
  )
  assert.equal(
    employeeMatchesDepartment(
      { departmentIds: ['dept_custom'], ancestorDepartmentIds: ['dept_ops', '0'] },
      'dept_fin'
    ),
    false
  )
})

test('Preview & Save payload builders strip action/roleId on save and keep openId on employee save', () => {
  const roleDraft = {
    name: '  库存查看  ',
    description: '  查看库存  ',
    permissions: ['inventory', 'inventory', 'products'] as const,
    subjects: [
      { type: 'department' as const, id: '0' },
      { type: 'department' as const, id: '0' },
      { type: 'person' as const, id: 'ou_alice' },
    ],
  }

  const previewCreate = buildPreviewPayload({
    action: 'createRole',
    revision: 'rev_1',
    role: { ...roleDraft, permissions: [...roleDraft.permissions] },
  })
  assert.equal(previewCreate.action, 'createRole')

  const saveRole = buildSaveRoleBody('rev_1', {
    ...roleDraft,
    permissions: [...roleDraft.permissions],
  })
  assert.deepEqual(saveRole, {
    revision: 'rev_1',
    role: {
      name: '库存查看',
      description: '查看库存',
      permissions: ['inventory', 'products'],
      subjects: [
        { type: 'department', id: '0' },
        { type: 'person', id: 'ou_alice' },
      ],
    },
  })
  assert.equal('action' in (saveRole as unknown as Record<string, unknown>), false)
  assert.equal('roleId' in (saveRole as unknown as Record<string, unknown>), false)

  const deleteBody = buildDeleteRoleBody('rev_2')
  assert.deepEqual(deleteBody, { revision: 'rev_2' })

  const saveEmp = buildSaveEmployeeBody('rev_3', 'ou_bob', {
    roleIds: ['r1', 'r1'],
    directGrant: { isSuperAdmin: false, permissions: ['invoices', 'create_invoices', 'invoices'] },
  })
  assert.deepEqual(saveEmp, {
    revision: 'rev_3',
    openId: 'ou_bob',
    employee: {
      roleIds: ['r1'],
      directGrant: { isSuperAdmin: false, permissions: ['invoices', 'create_invoices'] },
    },
  })
  assert.equal('action' in (saveEmp as unknown as Record<string, unknown>), false)
})

test('Role & Employee validation enforces duplicate names, self-demotion guard, and inactive employee rules', () => {
  const roles: StaffRole[] = [
    {
      id: 'r_fin',
      name: '财务审核',
      description: '财务对账',
      permissions: ['invoices', 'custom_order.finance'],
      subjects: [{ type: 'department', id: 'dept_fin' }],
    },
  ]

  assert.ok(
    validateRoleDraft({
      draft: { name: '   ', description: '', permissions: [], subjects: [] },
      existingRoles: roles,
      editingRoleId: null,
      locale: 'zh-CN',
    })
  )
  assert.ok(
    validateRoleDraft({
      draft: { name: '财务审核', description: '', permissions: [], subjects: [] },
      existingRoles: roles,
      editingRoleId: null,
      locale: 'zh-CN',
    })
  )
  assert.equal(
    validateRoleDraft({
      draft: { name: '财务审核', description: '更新说明', permissions: [], subjects: [] },
      existingRoles: roles,
      editingRoleId: 'r_fin',
      locale: 'zh-CN',
    }),
    null
  )

  const selfEmp: StaffEmployee = {
    openId: 'ou_self',
    name: '陈奕廷',
    avatarUrl: null,
    membershipsKnown: true,
    departmentIds: ['0'],
    ancestorDepartmentIds: [],
    roleIds: [],
    directGrant: { isSuperAdmin: true, permissions: [] },
    userId: 'usr_self',
    lastLoginAt: '2026-12-20T08:00:00.000Z',
    permissionVersion: 1,
    status: 'active',
    effective: {
      enabled: true,
      isSuperAdmin: true,
      permissions: [...STAFF_PERMISSION_CODES],
      sources: {},
    },
  }

  assert.ok(
    validateEmployeeDraft({
      employee: selfEmp,
      draft: { roleIds: [], directGrant: { isSuperAdmin: false, permissions: ['orders'] } },
      selfUserId: 'usr_self',
      locale: 'zh-CN',
    })
  )

  const departedEmp: StaffEmployee = {
    ...selfEmp,
    openId: 'ou_departed',
    name: '已离职员工',
    userId: 'usr_dep',
    status: 'departed',
    directGrant: { isSuperAdmin: false, permissions: ['orders'] },
  }
  // Cannot grant or retain permissions for departed staff
  assert.ok(
    validateEmployeeDraft({
      employee: departedEmp,
      draft: { roleIds: [], directGrant: { isSuperAdmin: false, permissions: ['orders'] } },
      selfUserId: 'usr_self',
      locale: 'zh-CN',
    })
  )
  // Clearing all access IS allowed for departed staff
  assert.equal(
    validateEmployeeDraft({
      employee: departedEmp,
      draft: { roleIds: [], directGrant: { isSuperAdmin: false, permissions: [] } },
      selfUserId: 'usr_self',
      locale: 'zh-CN',
    }),
    null
  )

  // Inherited roles are computed for read-only display and never merged into personal roleIds
  const deptMap = flattenDepartmentMap(sampleDepartments)
  const finMember: StaffEmployee = {
    ...selfEmp,
    openId: 'ou_fin',
    userId: 'usr_fin',
    departmentIds: ['dept_fin'],
    ancestorDepartmentIds: ['0'],
    roleIds: [],
  }
  const inherited = getEmployeeInheritedRoles({
    employee: finMember,
    roles,
    departmentMap: deptMap,
    departmentAccessEnabled: true,
  })
  assert.equal(inherited.length, 1)
  assert.equal(inherited[0].roleName, '财务审核')
  assert.deepEqual(inherited[0].departmentNames, ['财务部'])
  assert.equal(inherited[0].active, true)

  // Permission source formatting distinguishes department vs viaDepartmentId
  const roleNameById = new Map([['r_fin', '财务审核']])
  assert.equal(
    formatPermissionSourceBadge(
      { type: 'department', roleId: 'r_fin', departmentId: 'dept_ops', viaDepartmentId: 'dept_custom' },
      { roleNameById, departmentMap: deptMap, locale: 'zh-CN' }
    ),
    '继承自 运营中心（经由 定制顾问组）· 财务审核'
  )
  assert.equal(
    formatPermissionSourceBadge({ type: 'direct' }, { roleNameById, departmentMap: deptMap, locale: 'zh-CN' }),
    '个人直授'
  )
})

test('Dirty detection, cooldown calculation, initials, and 409/429 error formatting', () => {
  assert.equal(
    isRoleDraftDirty(
      { name: '运营', description: '', permissions: ['orders'], subjects: [] },
      { name: '运营', description: '', permissions: ['orders'], subjects: [] }
    ),
    false
  )
  assert.equal(
    isRoleDraftDirty(
      { name: '运营', description: '', permissions: ['orders', 'products'], subjects: [] },
      { name: '运营', description: '', permissions: ['orders'], subjects: [] }
    ),
    true
  )
  assert.equal(
    isEmployeeDraftDirty(
      { roleIds: ['r1'], directGrant: { isSuperAdmin: false, permissions: [] } },
      { roleIds: ['r1'], directGrant: { isSuperAdmin: false, permissions: [] } }
    ),
    false
  )
  assert.equal(
    dedupeRoleSubjects([
      { type: 'person', id: 'a' },
      { type: 'person', id: 'a' },
      { type: 'department', id: '0' },
    ]).length,
    2
  )

  const now = Date.parse('2026-12-20T10:00:00.000Z')
  assert.equal(
    computeCooldownRemainingSeconds('2026-12-20T10:00:45.000Z', null, now),
    45
  )
  assert.equal(
    computeCooldownRemainingSeconds('2026-12-20T09:59:00.000Z', now + 30_000, now),
    30
  )
  assert.equal(computeCooldownRemainingSeconds(null, null, now), 0)

  assert.equal(getInitials('陈奕廷'), '奕廷')
  assert.equal(getInitials('吴远（已离职）'), '吴远')
  assert.equal(getInitials('Ada Lin'), 'AL')

  const conflictErr = new StaffAccessApiError(409, 'Access changed', {
    code: 'STAFF_ACCESS_CONFLICT',
    serverRevision: 'rev_new',
  })
  assert.match(formatStaffAccessError(conflictErr, 'zh-CN'), /草稿已保留/)

  const cooldownErr = new StaffAccessApiError(429, 'Cooldown', {
    code: 'DIRECTORY_COOLDOWN',
    retryAfterSeconds: 42,
  })
  assert.match(formatStaffAccessError(cooldownErr, 'zh-CN'), /42 秒/)
})

test('Static UI guard: staff workbench files have zero backdrop-blur/filter and zero leaked legacy user-table/email creation copy', () => {
  const staffFiles = [
    path.join(ADMIN_SRC_DIR, 'app/(console)/settings/staff/page.tsx'),
    path.join(ADMIN_SRC_DIR, 'components/settings/staff-access-panel.tsx'),
    ...collectTsFiles(path.join(ADMIN_SRC_DIR, 'components/settings/staff')),
  ]
  for (const file of staffFiles) {
    const content = readFileSync(file, 'utf8')
    assert.equal(
      /backdrop-blur|backdrop-filter/i.test(content),
      false,
      `Forbidden backdrop-blur/backdrop-filter in ${path.basename(file)}`
    )
    assert.equal(
      /create_new_user|iam_binding_id|待审绑定新建账号|新建运营台账号|Medusa/i.test(content),
      false,
      `Legacy Medusa/user-creation artifact leaked in ${path.basename(file)}`
    )
    assert.equal(
      /avatarUrl/.test(content),
      false,
      `Contract forbids using raw avatarUrl in browser UI (${path.basename(file)})`
    )
  }
})
