import assert from 'node:assert/strict'
import { readdirSync, readFileSync, statSync } from 'node:fs'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

import { hasConsoleAccess, resolveNavPermissions } from '../../src/lib/permissions.ts'
import { validateAdminProxySegments } from '../../src/lib/bff/proxy-guard.ts'
import {
  STAFF_PERMISSION_CODES,
  changePermissionSelection,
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
  mergeEmployeeDraftOnRefresh,
  mergeRoleDraftOnRefresh,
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
  assert.equal(STAFF_PERMISSION_CODES.length, 38)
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
  assert.equal(totalGrouped, STAFF_PERMISSION_CODES.length)
  assert.equal(getPermissionLabel('content-read', 'zh-CN'), '内容查阅')
  assert.equal(getPermissionLabel('short-links', 'zh-CN'), '短链管理')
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
  assert.match(formatStaffAccessError(conflictErr, 'zh-CN'), /刷新最新数据合并草稿/)

  const cooldownErr = new StaffAccessApiError(429, 'Cooldown', {
    code: 'DIRECTORY_COOLDOWN',
    retryAfterSeconds: 42,
  })
  assert.match(formatStaffAccessError(cooldownErr, 'zh-CN'), /42 秒/)
})

test('P1-2: 3-way baseline merge preserves concurrent remote edits and flags overlapping field conflicts', () => {
  // Role non-overlapping merge: remote edits description, local adds inventory permission
  const roleBase = {
    name: '运营专员',
    description: '旧说明',
    permissions: ['orders', 'products'] as const,
    subjects: [{ type: 'department' as const, id: 'dept_ops' }],
  }
  const roleDraft = {
    name: '运营专员',
    description: '旧说明',
    permissions: ['orders', 'products', 'inventory'] as const,
    subjects: [{ type: 'department' as const, id: 'dept_ops' }],
  }
  const roleRemote = {
    name: '运营专员',
    description: '另一位管理员更新后的说明',
    permissions: ['orders', 'products', 'customers'] as const,
    subjects: [
      { type: 'department' as const, id: 'dept_ops' },
      { type: 'person' as const, id: 'ou_bob' },
    ],
  }

  const roleMerged = mergeRoleDraftOnRefresh({
    baseline: { ...roleBase, permissions: [...roleBase.permissions], subjects: [...roleBase.subjects] },
    draft: { ...roleDraft, permissions: [...roleDraft.permissions], subjects: [...roleDraft.subjects] },
    remote: { ...roleRemote, permissions: [...roleRemote.permissions], subjects: [...roleRemote.subjects] },
    locale: 'zh-CN',
  })
  assert.equal(roleMerged.conflicts.length, 0)
  assert.equal(roleMerged.merged.description, '另一位管理员更新后的说明')
  assert.deepEqual([...roleMerged.merged.permissions].sort(), ['customers', 'inventory', 'orders', 'products'])
  assert.equal(roleMerged.merged.subjects.length, 2)
  assert.equal(roleMerged.newBaseline.description, '另一位管理员更新后的说明')

  // Role overlapping conflict: both local and remote edit description differently
  const roleConflict = mergeRoleDraftOnRefresh({
    baseline: { ...roleBase, permissions: [...roleBase.permissions], subjects: [...roleBase.subjects] },
    draft: {
      ...roleDraft,
      description: '本地修改的说明',
      permissions: [...roleDraft.permissions],
      subjects: [...roleDraft.subjects],
    },
    remote: { ...roleRemote, permissions: [...roleRemote.permissions], subjects: [...roleRemote.subjects] },
    locale: 'zh-CN',
  })
  assert.equal(roleConflict.conflicts.length, 1)
  assert.equal(roleConflict.conflicts[0].field, 'description')
  assert.equal(roleConflict.conflicts[0].localDisplay, '本地修改的说明')
  assert.equal(roleConflict.conflicts[0].remoteDisplay, '另一位管理员更新后的说明')

  // R2 P1-2: Clicking Refresh a second time WITHOUT resolving conflict MUST preserve the conflict!
  const roleConflictSecondRefresh = mergeRoleDraftOnRefresh({
    baseline: roleConflict.newBaseline,
    draft: roleConflict.merged,
    remote: { ...roleRemote, permissions: [...roleRemote.permissions], subjects: [...roleRemote.subjects] },
    existingConflicts: roleConflict.conflicts,
    locale: 'zh-CN',
  })
  assert.equal(roleConflictSecondRefresh.conflicts.length, 1)
  assert.equal(roleConflictSecondRefresh.conflicts[0].field, 'description')
  assert.equal(roleConflictSecondRefresh.conflicts[0].remoteDisplay, '另一位管理员更新后的说明')

  // Once draft converges with remote value, conflict resolves automatically
  const roleConflictConverged = mergeRoleDraftOnRefresh({
    baseline: roleConflictSecondRefresh.newBaseline,
    draft: { ...roleConflictSecondRefresh.merged, description: '另一位管理员更新后的说明' },
    remote: { ...roleRemote, permissions: [...roleRemote.permissions], subjects: [...roleRemote.subjects] },
    existingConflicts: roleConflictSecondRefresh.conflicts,
    locale: 'zh-CN',
  })
  assert.equal(roleConflictConverged.conflicts.length, 0)

  // Employee non-overlapping merge: remote adds direct `orders`, local adds direct `email-log`
  const empBase = {
    roleIds: ['role_custom_adv'],
    directGrant: { isSuperAdmin: false, permissions: ['tracking'] as const },
  }
  const empDraft = {
    roleIds: ['role_custom_adv'],
    directGrant: { isSuperAdmin: false, permissions: ['tracking', 'email-log'] as const },
  }
  const empRemote = {
    roleIds: ['role_custom_adv', 'role_finance'],
    directGrant: { isSuperAdmin: false, permissions: ['tracking', 'orders'] as const },
  }
  const empMerged = mergeEmployeeDraftOnRefresh({
    baseline: { roleIds: [...empBase.roleIds], directGrant: { ...empBase.directGrant, permissions: [...empBase.directGrant.permissions] } },
    draft: { roleIds: [...empDraft.roleIds], directGrant: { ...empDraft.directGrant, permissions: [...empDraft.directGrant.permissions] } },
    remote: { roleIds: [...empRemote.roleIds], directGrant: { ...empRemote.directGrant, permissions: [...empRemote.directGrant.permissions] } },
    locale: 'zh-CN',
  })
  assert.equal(empMerged.conflicts.length, 0)
  assert.deepEqual([...empMerged.merged.roleIds].sort(), ['role_custom_adv', 'role_finance'])
  assert.deepEqual([...empMerged.merged.directGrant.permissions].sort(), ['email-log', 'orders', 'tracking'])
  assert.deepEqual([...empMerged.newBaseline.directGrant.permissions].sort(), ['orders', 'tracking'])

  // Employee overlapping conflict: superadmin changed in opposite directions
  const empConflict = mergeEmployeeDraftOnRefresh({
    baseline: { roleIds: [], directGrant: { isSuperAdmin: false, permissions: [] } },
    draft: { roleIds: [], directGrant: { isSuperAdmin: true, permissions: [] } },
    remote: { roleIds: [], directGrant: { isSuperAdmin: true, permissions: [] } },
    locale: 'zh-CN',
  })
  // Same target value converges with 0 conflicts
  assert.equal(empConflict.conflicts.length, 0)
  assert.equal(empConflict.merged.directGrant.isSuperAdmin, true)
})

test('P2-2: formatStaffAccessError never leaks raw 500/upstream Medusa or openId error strings', () => {
  const err500 = new StaffAccessApiError(500, 'Medusa user table error, openId=ou_demo_test')
  const msg500Zh = formatStaffAccessError(err500, 'zh-CN')
  const msg500En = formatStaffAccessError(err500, 'en')
  assert.doesNotMatch(msg500Zh, /Medusa|user|openId|ou_demo_test/i)
  assert.doesNotMatch(msg500En, /Medusa|user|openId|ou_demo_test/i)

  const unknownErr = new Error('Medusa user table error, openId=ou_demo_test')
  const msgUnknown = formatStaffAccessError(unknownErr, 'zh-CN')
  assert.doesNotMatch(msgUnknown, /Medusa|user|openId|ou_demo_test/i)

  const err400Dup = new StaffAccessApiError(400, 'HTTP 400', {
    validationReason: 'DUPLICATE_ROLE_NAME',
  })
  assert.match(formatStaffAccessError(err400Dup, 'zh-CN'), /角色名称已存在/)

  const err400Raw = new StaffAccessApiError(400, 'Medusa internal openId=ou_secret')
  assert.doesNotMatch(formatStaffAccessError(err400Raw, 'zh-CN'), /Medusa|openId/i)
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

test('Permission matrix follows console navigation and isolates CLI tasks', () => {
  const groups = groupPermissionCodes()
  assert.deepEqual(groups.map(group => group.zh), [
    '订单、推进与账单', '商品、库存与营销', '客户与评价', '数据与店铺设置', '关键审批与财务职责', '内容与页面', '素材库',
  ])
  assert.deepEqual(groups.map(group => group.items.map(item => item.code)), [
    ['orders', 'custom-orders', 'short-links', 'invoices', 'create_invoices'],
    ['products', 'products-publish', 'inventory', 'promotions'],
    ['customers', 'reviews', 'product-reviews'],
    ['tracking', 'tracking-manage', 'store-settings', 'store-settings-edit', 'contact-channels-edit', 'email-log', 'email-manage'],
    ['manage_payment_limit', 'custom_order.supervisor', 'custom_order.finance', 'custom_order.admin'],
    ['catalog-read', 'content-read', 'category-preview', 'category-edit', 'category-publish', 'stories-read', 'stories-edit', 'stories-publish', 'landing-preview', 'landing-edit', 'pay-cli-read', 'pay-cli-create', 'pay-cli-manage'],
    ['for-you-select', 'for-you-manage'],
  ])
})

test('Single and filtered group edits add prerequisites and clear all dependent grants without rewriting legacy grants', () => {
  for (const [parent, child] of [
    ['invoices', 'create_invoices'], ['products', 'products-publish'], ['products', 'inventory'],
    ['store-settings', 'store-settings-edit'], ['tracking', 'tracking-manage'], ['email-log', 'email-manage'],
    ['category-preview', 'category-edit'], ['category-preview', 'category-publish'], ['landing-preview', 'landing-edit'],
    ['stories-read', 'stories-edit'], ['stories-read', 'stories-publish'], ['for-you-select', 'for-you-manage'],
    ['pay-cli-read', 'pay-cli-create'], ['pay-cli-read', 'pay-cli-manage'],
  ] as const) {
    const selected = changePermissionSelection(['orders'], [child], true)
    assert.deepEqual(selected, ['orders', parent, child])
    assert.deepEqual(changePermissionSelection(selected, [parent], false), ['orders'])
    assert.deepEqual(changePermissionSelection(selected, [child], false), ['orders', parent])
    assert.deepEqual(changePermissionSelection([], [child], true, [child]), [])
  }
  const filtered = changePermissionSelection(['create_invoices'], ['inventory', 'products-publish'], true)
  assert.deepEqual(filtered, ['create_invoices', 'products', 'inventory', 'products-publish'])
  assert.deepEqual(changePermissionSelection(filtered, ['products'], false), ['create_invoices'])
})

test('For You role and direct grants share the Material Library matrix without console access', () => {
  const codes = ['for-you-select', 'for-you-manage'] as const
  const group = groupPermissionCodes().find(group => group.key === 'material_library')
  assert.equal(group?.en, 'Material Library')
  assert.deepEqual(group?.items.map(item => item.en), ['For You Curated Selection', 'For You Curated Management'])
  const both = changePermissionSelection([], ['for-you-manage'], true)
  for (const permissions of [both, changePermissionSelection(both, ['for-you-select'], false)]) {
    const role = buildSaveRoleBody('1', { name: '素材库', description: '', permissions, subjects: [] })
    const employee = buildSaveEmployeeBody('1', 'person', { roleIds: [], directGrant: { isSuperAdmin: false, permissions } })
    assert.deepEqual(role.role.permissions, permissions)
    assert.deepEqual(employee.employee.directGrant.permissions, permissions)
  }
  for (const pages of [...codes.map(code => [code]), both]) {
    const grant = { enabled: true, super_admin: false, pages, create_invoices: false, manage_payment_limit: false }
    assert.equal(hasConsoleAccess(grant), false)
    assert.deepEqual(resolveNavPermissions(grant), resolveNavPermissions(null))
  }
})

test('Console actions use the same permission as their navigation entry', () => {
  const src = (name: string) => readFileSync(path.join(ADMIN_SRC_DIR, name + '.tsx'), 'utf8')
  for (const file of ['app/(console)/unified-orders/page', 'app/(console)/order-progress/page']) {
    assert.match(src(file), /if \(!permissions\.canAccessUnifiedOrders\)/)
  }
  assert.match(src('components/orders/unified-order-detail-sheet'), /isEligibleForQuickProgress = permissions\.canAccessUnifiedOrders/)
  assert.match(src('components/layout/admin-shell'), /permissions\.canAccessUnifiedOrders && \([\s\S]{0,200}\/order-progress/)
  assert.match(src('app/(console)/marketing/promotions/page'), /if \(!permissions\.canAccessPromotions\)/)
  assert.match(src('app/(console)/short-links/page'), /permissions\.canManageShortLinks && link\.status/)
  const reviews = src('app/(console)/reviews/page')
  assert.match(reviews, /canWriteStore && importReviews\('reviews'/)
  assert.match(reviews, /canWriteProduct && importReviews\('product-reviews'/)
  assert.match(reviews, /canWritePolicy = settingsSection === 'reviews' \? canWriteStore : canWriteProduct/)
  assert.match(src('components/settings/store-settings-panel'), /canWriteWebsite && <DailySyncPanel/)
  assert.match(src('components/tracking/tracking-workbench'), /canManageTracking && replayable/)
  assert.match(src('components/settings/comms/comms-center-workbench'), /const canManage = canManageComms\(session\)/)
})
