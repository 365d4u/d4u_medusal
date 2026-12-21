import assert from 'node:assert/strict'
import { spawn, type ChildProcess } from 'node:child_process'
import http from 'node:http'
import net from 'node:net'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { chromium } from 'playwright'

import {
  STAFF_PERMISSION_CODES,
  type StaffChange,
  type StaffDepartmentNode,
  type StaffDirectorySync,
  type StaffEffectiveAccess,
  type StaffEmployee,
  type StaffImpact,
  type StaffPermission,
  type StaffPermissionSource,
  type StaffPreview,
  type StaffRole,
  type StaffRoleSubject,
} from '../../src/lib/staff-access-api.ts'

const THIS_DIR = path.dirname(fileURLToPath(import.meta.url))
const ADMIN_ROOT = path.resolve(THIS_DIR, '../..')
const BASE_PATH = (process.env.STAFF_E2E_BASE_PATH || '').replace(/\/+$/, '')
const CAPTURE_SHOTS = process.env.STAFF_CAPTURE_SCREENSHOTS === '1'
const ROLES_SHOT = '/tmp/item317-staff-roles.png'
const EMPLOYEES_SHOT = '/tmp/item317-staff-employees.png'
const PREVIEW_SHOT = '/tmp/item317-staff-preview.png'

function getFreePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const srv = net.createServer()
    srv.unref()
    srv.on('error', reject)
    srv.listen(0, '127.0.0.1', () => {
      const addr = srv.address()
      const port = typeof addr === 'object' && addr ? addr.port : 0
      srv.close(err => (err ? reject(err) : resolve(port)))
    })
  })
}

async function waitForHttp(url: string, timeoutMs = 30_000): Promise<void> {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    try {
      const res = await fetch(url, { redirect: 'manual' })
      if (res.status > 0) return
    } catch {
      // Wait for bind
    }
    await new Promise(r => setTimeout(r, 200))
  }
  throw new Error(`Timed out waiting for ${url}`)
}

function readJsonBody(req: http.IncomingMessage): Promise<Record<string, unknown>> {
  return new Promise(resolve => {
    const chunks: Buffer[] = []
    req.on('data', chunk => chunks.push(Buffer.from(chunk)))
    req.on('end', () => {
      const raw = Buffer.concat(chunks).toString('utf8')
      if (!raw) return resolve({})
      try {
        resolve(JSON.parse(raw) as Record<string, unknown>)
      } catch {
        resolve({})
      }
    })
  })
}

interface MockPersonRecord {
  openId: string
  name: string
  avatarUrl: string | null
  membershipsKnown: boolean
  departmentIds: string[]
  ancestorDepartmentIds: string[]
  userId: string | null
  lastLoginAt: string | null
  permissionVersion: number | null
  status: 'active' | 'departed' | 'unlisted'
  directGrant: { isSuperAdmin: boolean; permissions: StaffPermission[] }
}

function createWave1StaffMockMedusa() {
  let revNum = 1
  const currentRevision = () => `rev_w1_${revNum}`

  const syncState: StaffDirectorySync = {
    upstreamProvider: 'feishu',
    upstreamAppId: 'cli_365d_staff',
    directoryFresh: true,
    departmentAccessEnabled: true,
    snapshotAt: '2026-12-20T09:10:00.000Z',
    lastSyncedAt: '2026-12-20T09:10:00.000Z',
    lastTrustedAt: '2026-12-20T09:10:00.000Z',
    nextSyncAt: '2026-12-20T09:25:00.000Z',
    manualSyncAfter: null,
    consecutiveFailures: 0,
    lastError: null,
    maxAgeSeconds: 2700,
  }

  const departments: StaffDepartmentNode[] = [
    {
      id: '0',
      name: '365D 总部',
      parentId: null,
      directMemberCount: 1,
      totalMemberCount: 5,
      children: [
        {
          id: 'dept_ops',
          name: '运营中心',
          parentId: '0',
          directMemberCount: 1,
          totalMemberCount: 3,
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
              name: '新业务筹备组',
              parentId: 'dept_ops',
              directMemberCount: 0,
              totalMemberCount: 0,
              children: [],
            },
          ],
        },
        {
          id: 'dept_fin',
          name: '财务中心',
          parentId: '0',
          directMemberCount: 1,
          totalMemberCount: 1,
          children: [],
        },
      ],
    },
  ]

  const people: MockPersonRecord[] = [
    {
      openId: 'ou_super_chen',
      name: '陈奕廷',
      avatarUrl: 'https://s1-imfile.feishucdn.com/should-not-render.png',
      membershipsKnown: true,
      departmentIds: ['0'],
      ancestorDepartmentIds: [],
      userId: 'usr_super_chen',
      lastLoginAt: '2026-12-20T09:05:00.000Z',
      permissionVersion: 3,
      status: 'active',
      directGrant: { isSuperAdmin: true, permissions: [] },
    },
    {
      openId: 'ou_ops_lin',
      name: '林安',
      avatarUrl: null,
      membershipsKnown: true,
      departmentIds: ['dept_custom'],
      ancestorDepartmentIds: ['dept_ops', '0'],
      userId: 'usr_ops_lin',
      lastLoginAt: '2026-12-20T08:40:00.000Z',
      permissionVersion: 2,
      status: 'active',
      directGrant: { isSuperAdmin: false, permissions: ['tracking'] },
    },
    {
      openId: 'ou_custom_zhou',
      name: '周明',
      avatarUrl: null,
      membershipsKnown: true,
      departmentIds: ['dept_custom'],
      ancestorDepartmentIds: ['dept_ops', '0'],
      userId: null,
      lastLoginAt: null,
      permissionVersion: null,
      status: 'active',
      directGrant: { isSuperAdmin: false, permissions: [] },
    },
    {
      openId: 'ou_ops_lead',
      name: '张胜超',
      avatarUrl: null,
      membershipsKnown: true,
      departmentIds: ['dept_ops'],
      ancestorDepartmentIds: ['0'],
      userId: 'usr_ops_lead',
      lastLoginAt: '2026-12-19T18:20:00.000Z',
      permissionVersion: 1,
      status: 'active',
      directGrant: { isSuperAdmin: false, permissions: [] },
    },
    {
      openId: 'ou_fin_xie',
      name: '谢锋',
      avatarUrl: null,
      membershipsKnown: true,
      departmentIds: ['dept_fin'],
      ancestorDepartmentIds: ['0'],
      userId: 'usr_fin_xie',
      lastLoginAt: '2026-12-20T07:30:00.000Z',
      permissionVersion: 4,
      status: 'active',
      directGrant: { isSuperAdmin: false, permissions: ['create_invoices'] },
    },
    {
      openId: 'ou_dep_wu',
      name: '吴远（已离职）',
      avatarUrl: null,
      membershipsKnown: false,
      departmentIds: [],
      ancestorDepartmentIds: [],
      userId: 'usr_dep_wu',
      lastLoginAt: '2026-11-01T10:00:00.000Z',
      permissionVersion: 2,
      status: 'departed',
      directGrant: { isSuperAdmin: false, permissions: ['orders'] },
    },
  ]

  let roles: StaffRole[] = [
    {
      id: 'role_ops_base',
      name: '运营专员',
      description: '负责日常订单、商品目录及客户咨询跟进',
      permissions: ['orders', 'products', 'customers'],
      subjects: [{ type: 'department', id: 'dept_ops' }],
    },
    {
      id: 'role_custom_adv',
      name: '定制顾问',
      description: '负责定制履约看板与客户沟通',
      permissions: ['custom-orders', 'reviews'],
      subjects: [{ type: 'person', id: 'ou_ops_lin' }],
    },
    {
      id: 'role_finance',
      name: '财务对账',
      description: '负责发票、对账与退款审批',
      permissions: ['invoices', 'custom_order.finance'],
      subjects: [{ type: 'department', id: 'dept_fin' }],
    },
  ]

  const hooks = {
    bumpRevisionBeforeNextWrite: false,
    nextSyncReturns429: false,
    failNextDirectoryWith500Raw: null as string | null,
    failNextDirectoryWith503: false,
    delayEmployeeDetailOpenId: null as string | null,
    delayedDetailRelease: null as (() => void) | null,
    delayedDetailEnteredPromise: null as Promise<void> | null,
    delayedDetailEnteredResolve: null as (() => void) | null,
    delayRevokeMs: 0,
    concurrentHookBeforeNextWrite: null as (() => void) | null,
    afterNextRolePutHook: null as (() => void) | null,
    clearSyncCooldown: () => {
      syncState.manualSyncAfter = null
    },
    capturedRequests: [] as Array<{ method: string; pathname: string; body: Record<string, unknown> }>,
    revokedCalls: [] as Array<{ openId: string; revision: string }>,
    syncCount: 0,
    mutateRoleConcurrent: (roleId: string, patch: Partial<StaffRole>) => {
      roles = roles.map(r => (r.id === roleId ? { ...r, ...patch } : r))
      revNum++
    },
    deleteRoleConcurrent: (roleId: string) => {
      roles = roles.filter(r => r.id !== roleId)
      revNum++
    },
    mutateEmployeeDirectConcurrent: (openId: string, permissions: StaffPermission[]) => {
      const target = people.find(p => p.openId === openId)
      if (target) {
        target.directGrant = { ...target.directGrant, permissions: [...permissions] }
      }
      revNum++
    },
  }

  function computeEffective(
    person: MockPersonRecord,
    roleList: readonly StaffRole[],
    deptEnabled: boolean
  ): StaffEffectiveAccess {
    if (person.status === 'departed') {
      return { enabled: false, isSuperAdmin: false, permissions: [], sources: {} }
    }
    const sources: Partial<Record<StaffPermission, StaffPermissionSource[]>> = {}
    const addSource = (code: StaffPermission, src: StaffPermissionSource) => {
      if (!sources[code]) sources[code] = []
      sources[code]!.push(src)
    }

    if (person.directGrant.isSuperAdmin) {
      for (const code of STAFF_PERMISSION_CODES) {
        addSource(code, { type: 'super_admin' })
      }
    }
    for (const code of person.directGrant.permissions) {
      addSource(code, { type: 'direct' })
    }
    for (const role of roleList) {
      if (role.subjects.some(s => s.type === 'person' && s.id === person.openId)) {
        for (const code of role.permissions) {
          addSource(code, { type: 'person', roleId: role.id })
        }
      }
      if (deptEnabled && person.membershipsKnown && person.status === 'active') {
        const allDepts = [...person.departmentIds, ...person.ancestorDepartmentIds]
        for (const subj of role.subjects) {
          if (subj.type === 'department' && allDepts.includes(subj.id)) {
            const viaDept = person.departmentIds[0] || subj.id
            for (const code of role.permissions) {
              addSource(code, {
                type: 'department',
                roleId: role.id,
                departmentId: subj.id,
                viaDepartmentId: viaDept,
              })
            }
          }
        }
      }
    }

    const perms = Object.keys(sources) as StaffPermission[]
    return {
      enabled: person.directGrant.isSuperAdmin || perms.length > 0,
      isSuperAdmin: person.directGrant.isSuperAdmin,
      permissions: perms,
      sources,
    }
  }

  function projectEmployee(person: MockPersonRecord, roleList: readonly StaffRole[]): StaffEmployee {
    const personalRoleIds = roleList
      .filter(r => r.subjects.some(s => s.type === 'person' && s.id === person.openId))
      .map(r => r.id)
    return {
      openId: person.openId,
      name: person.name,
      avatarUrl: person.avatarUrl,
      membershipsKnown: person.membershipsKnown,
      departmentIds: person.departmentIds,
      ancestorDepartmentIds: person.ancestorDepartmentIds,
      roleIds: personalRoleIds,
      directGrant: {
        isSuperAdmin: person.directGrant.isSuperAdmin,
        permissions: [...person.directGrant.permissions],
      },
      userId: person.userId,
      lastLoginAt: person.lastLoginAt,
      permissionVersion: person.permissionVersion,
      status: person.status,
      effective: computeEffective(person, roleList, syncState.departmentAccessEnabled),
    }
  }

  function simulateChange(change: StaffChange): {
    nextRoles: StaffRole[]
    nextPeople: MockPersonRecord[]
    preview: StaffPreview
    createdOrUpdatedRole?: StaffRole
  } {
    const nextPeople = people.map(p => ({
      ...p,
      directGrant: {
        isSuperAdmin: p.directGrant.isSuperAdmin,
        permissions: [...p.directGrant.permissions],
      },
    }))
    let nextRoles = roles.map(r => ({
      ...r,
      permissions: [...r.permissions],
      subjects: r.subjects.map(s => ({ ...s })),
    }))
    let createdOrUpdatedRole: StaffRole | undefined

    if (change.action === 'createRole') {
      const newRole: StaffRole = {
        id: `role_new_${revNum + 1}`,
        name: change.role.name.trim(),
        description: change.role.description.trim(),
        permissions: [...change.role.permissions],
        subjects: change.role.subjects.map(s => ({ ...s })),
      }
      nextRoles.push(newRole)
      createdOrUpdatedRole = newRole
    } else if (change.action === 'updateRole') {
      nextRoles = nextRoles.map(r => {
        if (r.id !== change.roleId) return r
        const updated: StaffRole = {
          id: r.id,
          name: change.role.name.trim(),
          description: change.role.description.trim(),
          permissions: [...change.role.permissions],
          subjects: change.role.subjects.map(s => ({ ...s })),
        }
        createdOrUpdatedRole = updated
        return updated
      })
    } else if (change.action === 'deleteRole') {
      nextRoles = nextRoles.filter(r => r.id !== change.roleId)
    } else if (change.action === 'updateEmployee') {
      const target = nextPeople.find(p => p.openId === change.openId)
      if (target) {
        target.directGrant = {
          isSuperAdmin: change.employee.directGrant.isSuperAdmin,
          permissions: [...change.employee.directGrant.permissions],
        }
      }
      nextRoles = nextRoles.map(r => {
        const subjects = r.subjects.filter(s => !(s.type === 'person' && s.id === change.openId))
        if (change.employee.roleIds.includes(r.id)) {
          subjects.push({ type: 'person', id: change.openId })
        }
        return { ...r, subjects }
      })
    }

    const affected: StaffImpact[] = []
    let totalGained = 0
    let totalLost = 0
    for (const beforePerson of people) {
      const afterPerson = nextPeople.find(p => p.openId === beforePerson.openId)!
      const beforeEff = computeEffective(beforePerson, roles, syncState.departmentAccessEnabled)
      const afterEff = computeEffective(afterPerson, nextRoles, syncState.departmentAccessEnabled)
      const added = afterEff.permissions.filter(c => !beforeEff.permissions.includes(c))
      const removed = beforeEff.permissions.filter(c => !afterEff.permissions.includes(c))
      const gained = added.length > 0 || (!beforeEff.isSuperAdmin && afterEff.isSuperAdmin)
      const lost = removed.length > 0 || (beforeEff.isSuperAdmin && !afterEff.isSuperAdmin)
      if (!gained && !lost) continue
      if (gained) totalGained++
      if (lost) totalLost++
      affected.push({
        openId: beforePerson.openId,
        name: beforePerson.name,
        added,
        removed,
        superAdminBefore: beforeEff.isSuperAdmin,
        superAdminAfter: afterEff.isSuperAdmin,
      })
    }

    return {
      nextRoles,
      nextPeople,
      createdOrUpdatedRole,
      preview: {
        revision: currentRevision(),
        totalAffected: affected.length,
        totalGained,
        totalLost,
        affected,
      },
    }
  }

  const server = http.createServer(async (req, res) => {
    const method = (req.method || 'GET').toUpperCase()
    const url = new URL(req.url || '/', 'http://127.0.0.1')
    const pathname = url.pathname

    const sendJson = (status: number, body: unknown, extraHeaders?: Record<string, string>) => {
      res.writeHead(status, { 'Content-Type': 'application/json', ...(extraHeaders || {}) })
      res.end(JSON.stringify(body))
    }

    if (pathname === '/auth/staff/iam/config' && method === 'GET') {
      return sendJson(200, {
        enabled: true,
        console_iam_enabled: false,
        password_login_enabled: true,
        legacy_feishu_enabled: false,
        start_path: '/auth/staff/iam/start',
        logout_path: '/auth/staff/iam/logout',
      })
    }

    if (pathname === '/auth/user/emailpass' && method === 'POST') {
      return sendJson(200, { token: 'tok_super_chen' })
    }

    const authHeader = String(req.headers.authorization || '')
    if (!authHeader.includes('tok_super_chen')) {
      return sendJson(401, { code: 'UNAUTHORIZED', message: 'Sign in required' })
    }

    if (pathname === '/admin/staff-access/me' && method === 'GET') {
      return sendJson(200, {
        grant: {
          enabled: true,
          super_admin: true,
          pages: STAFF_PERMISSION_CODES.slice(0, 11),
          create_invoices: true,
          manage_payment_limit: true,
          custom_order_role: 'admin',
        },
        auth_provider: 'staff_iam',
        iam_profile: {
          subject: 'sub_super_chen',
          display_name: '陈奕廷',
          email: null,
          avatar_url: null,
        },
        pages: STAFF_PERMISSION_CODES.slice(0, 11).map(id => ({ id, label: id })),
      })
    }

    if (pathname === '/admin/users/me' && method === 'GET') {
      return sendJson(200, {
        user: { id: 'usr_super_chen', email: null, first_name: '陈奕廷', last_name: '' },
      })
    }

    // ---- Wave 1 Staff Directory & RBAC Endpoints ----
    if (pathname === '/admin/staff-access/directory' && method === 'GET') {
      if (hooks.failNextDirectoryWith500Raw) {
        const raw = hooks.failNextDirectoryWith500Raw
        hooks.failNextDirectoryWith500Raw = null
        return sendJson(500, { code: 'INTERNAL_ERROR', message: raw })
      }
      if (hooks.failNextDirectoryWith503) {
        hooks.failNextDirectoryWith503 = false
        return sendJson(503, { code: 'UPSTREAM_UNAVAILABLE', message: 'Temporary outage' })
      }
      return sendJson(200, {
        revision: currentRevision(),
        sync: { ...syncState },
        departments,
        people: people
          .filter(p => p.status === 'active')
          .map(({ openId, name, avatarUrl, membershipsKnown, departmentIds, ancestorDepartmentIds }) => ({
            openId,
            name,
            avatarUrl,
            membershipsKnown,
            departmentIds,
            ancestorDepartmentIds,
          })),
      })
    }

    if (pathname === '/admin/staff-access/directory/sync' && method === 'POST') {
      const body = await readJsonBody(req)
      hooks.capturedRequests.push({ method, pathname, body })
      if (hooks.nextSyncReturns429) {
        hooks.nextSyncReturns429 = false
        return sendJson(
          429,
          { code: 'DIRECTORY_COOLDOWN', retryAfter: 45 },
          { 'Retry-After': '45' }
        )
      }
      hooks.syncCount++
      revNum++
      syncState.directoryFresh = true
      syncState.departmentAccessEnabled = true
      syncState.lastSyncedAt = '2026-12-20T09:30:00.000Z'
      syncState.lastTrustedAt = '2026-12-20T09:30:00.000Z'
      syncState.manualSyncAfter = new Date(Date.now() + 60_000).toISOString()
      return sendJson(200, {
        revision: currentRevision(),
        sync: { ...syncState },
        changed: true,
      })
    }

    if (pathname === '/admin/staff-access/roles' && method === 'GET') {
      return sendJson(200, {
        revision: currentRevision(),
        roles,
        permissionCodes: STAFF_PERMISSION_CODES,
      })
    }

    if (pathname === '/admin/staff-access/employees' && method === 'GET') {
      return sendJson(200, {
        revision: currentRevision(),
        self: 'usr_super_chen',
        employees: people.map(p => projectEmployee(p, roles)),
      })
    }

    if (pathname === '/admin/staff-access/employees/detail' && method === 'POST') {
      const body = await readJsonBody(req)
      hooks.capturedRequests.push({ method, pathname, body })
      const target = people.find(p => p.openId === body.openId)
      if (!target) return sendJson(404, { code: 'NOT_FOUND', message: 'Not found' })
      // Capture snapshot BEFORE awaiting delay so delayed response genuinely delivers pre-save revision & state!
      const capturedPayload = {
        revision: currentRevision(),
        employee: structuredClone(projectEmployee(target, roles)),
      }
      if (hooks.delayEmployeeDetailOpenId && hooks.delayEmployeeDetailOpenId === target.openId) {
        hooks.delayEmployeeDetailOpenId = null
        hooks.delayedDetailEnteredResolve?.()
        await new Promise<void>(resolve => {
          hooks.delayedDetailRelease = resolve
        })
        hooks.delayedDetailRelease = null
      }
      return sendJson(200, capturedPayload)
    }

    if (pathname === '/admin/staff-access/employees/revoke' && method === 'POST') {
      const body = await readJsonBody(req)
      hooks.capturedRequests.push({ method, pathname, body })
      if (hooks.delayRevokeMs > 0) {
        const wait = hooks.delayRevokeMs
        hooks.delayRevokeMs = 0
        await new Promise(r => setTimeout(r, wait))
      }
      if (body.revision !== currentRevision()) {
        return sendJson(409, {
          code: 'STAFF_ACCESS_CONFLICT',
          message: 'Access changed. Reload and preview again.',
          revision: currentRevision(),
        })
      }
      hooks.revokedCalls.push({
        openId: String(body.openId || ''),
        revision: String(body.revision || ''),
      })
      revNum++
      return sendJson(200, { revision: currentRevision(), revoked: 2 })
    }

    if (pathname === '/admin/staff-access/preview' && method === 'POST') {
      const body = await readJsonBody(req)
      hooks.capturedRequests.push({ method, pathname, body })
      if (body.revision !== currentRevision()) {
        return sendJson(409, {
          code: 'STAFF_ACCESS_CONFLICT',
          message: 'Access changed. Reload and preview again.',
          revision: currentRevision(),
        })
      }
      const sim = simulateChange(body as unknown as StaffChange)
      return sendJson(200, sim.preview)
    }

    if (pathname === '/admin/staff-access/roles' && method === 'POST') {
      const body = await readJsonBody(req)
      hooks.capturedRequests.push({ method, pathname, body })
      assert.equal('action' in body, false, 'POST /roles must strip action')
      if (hooks.bumpRevisionBeforeNextWrite) {
        hooks.bumpRevisionBeforeNextWrite = false
        revNum++
      }
      if (body.revision !== currentRevision()) {
        return sendJson(409, {
          code: 'STAFF_ACCESS_CONFLICT',
          message: 'Access changed. Reload and preview again.',
          revision: currentRevision(),
        })
      }
      const sim = simulateChange({
        action: 'createRole',
        revision: String(body.revision),
        role: body.role as StaffRole,
      })
      roles = sim.nextRoles
      revNum++
      return sendJson(200, { revision: currentRevision(), role: sim.createdOrUpdatedRole })
    }

    const roleIdMatch = /^\/admin\/staff-access\/roles\/([^/]+)$/.exec(pathname)
    if (roleIdMatch && method === 'PUT') {
      const roleId = decodeURIComponent(roleIdMatch[1])
      const body = await readJsonBody(req)
      hooks.capturedRequests.push({ method, pathname, body })
      assert.equal('action' in body, false, 'PUT /roles/:id must strip action')
      assert.equal('roleId' in body, false, 'PUT /roles/:id must strip roleId')
      if (hooks.concurrentHookBeforeNextWrite) {
        const fn = hooks.concurrentHookBeforeNextWrite
        hooks.concurrentHookBeforeNextWrite = null
        fn()
      }
      if (hooks.bumpRevisionBeforeNextWrite) {
        hooks.bumpRevisionBeforeNextWrite = false
        revNum++
      }
      if (body.revision !== currentRevision()) {
        return sendJson(409, {
          code: 'STAFF_ACCESS_CONFLICT',
          message: 'Access changed. Reload and preview again.',
          revision: currentRevision(),
        })
      }
      const sim = simulateChange({
        action: 'updateRole',
        roleId,
        revision: String(body.revision),
        role: body.role as StaffRole,
      })
      roles = sim.nextRoles
      revNum++
      const responsePayload = {
        revision: currentRevision(),
        role: structuredClone(sim.createdOrUpdatedRole),
      }
      if (hooks.afterNextRolePutHook) {
        const fn = hooks.afterNextRolePutHook
        hooks.afterNextRolePutHook = null
        fn()
      }
      return sendJson(200, responsePayload)
    }

    if (roleIdMatch && method === 'DELETE') {
      const roleId = decodeURIComponent(roleIdMatch[1])
      const body = await readJsonBody(req)
      hooks.capturedRequests.push({ method, pathname, body })
      assert.equal(typeof body.revision, 'string', 'DELETE /roles/:id must keep JSON body with revision')
      if (body.revision !== currentRevision()) {
        return sendJson(409, {
          code: 'STAFF_ACCESS_CONFLICT',
          message: 'Access changed. Reload and preview again.',
          revision: currentRevision(),
        })
      }
      const sim = simulateChange({
        action: 'deleteRole',
        roleId,
        revision: String(body.revision),
      })
      roles = sim.nextRoles
      revNum++
      return sendJson(200, { revision: currentRevision() })
    }

    if (pathname === '/admin/staff-access/employees' && method === 'PUT') {
      const body = await readJsonBody(req)
      hooks.capturedRequests.push({ method, pathname, body })
      assert.equal('action' in body, false, 'PUT /employees must strip action')
      if (hooks.concurrentHookBeforeNextWrite) {
        const fn = hooks.concurrentHookBeforeNextWrite
        hooks.concurrentHookBeforeNextWrite = null
        fn()
      }
      if (body.revision !== currentRevision()) {
        return sendJson(409, {
          code: 'STAFF_ACCESS_CONFLICT',
          message: 'Access changed. Reload and preview again.',
          revision: currentRevision(),
        })
      }
      const sim = simulateChange({
        action: 'updateEmployee',
        revision: String(body.revision),
        openId: String(body.openId),
        employee: body.employee as { roleIds: string[]; directGrant: { isSuperAdmin: boolean; permissions: StaffPermission[] } },
      })
      roles = sim.nextRoles
      people.splice(0, people.length, ...sim.nextPeople)
      revNum++
      const updated = people.find(p => p.openId === body.openId)!
      return sendJson(200, {
        revision: currentRevision(),
        employee: projectEmployee(updated, roles),
      })
    }

    return sendJson(200, {})
  })

  return { server, hooks, syncState }
}

test(`Item 317 Wave 2 Staff Directory RBAC E2E (${BASE_PATH || 'root'})`, { timeout: 120_000 }, async t => {
  const mockPort = await getFreePort()
  const nextPort = await getFreePort()
  const origin = `http://127.0.0.1:${nextPort}`
  const baseUrl = `${origin}${BASE_PATH}`

  const { server: mockServer, hooks } = createWave1StaffMockMedusa()
  await new Promise<void>(resolve => mockServer.listen(mockPort, '127.0.0.1', resolve))

  let nextProc: ChildProcess | null = null
  const browser = await chromium.launch({ headless: true })

  try {
    const nextBin = path.join(ADMIN_ROOT, 'node_modules/.bin/next')
    nextProc = spawn(nextBin, ['start', '-H', '127.0.0.1', '-p', String(nextPort)], {
      cwd: ADMIN_ROOT,
      env: {
        ...process.env,
        NODE_ENV: 'production',
        MEDUSA_BACKEND_URL: `http://127.0.0.1:${mockPort}`,
        NEXT_PUBLIC_BASE_PATH: BASE_PATH,
        STAFF_CONSOLE_ORIGIN: origin,
      },
      stdio: 'pipe',
    })

    await waitForHttp(`${baseUrl}/login`)

    const context = await browser.newContext({
      viewport: { width: 1440, height: 900 },
      deviceScaleFactor: 2,
    })
    const page = await context.newPage()
    page.setDefaultTimeout(12_000)

    const pageErrors: string[] = []
    const consoleErrors: string[] = []
    const leakedRootApiRequests: string[] = []

    page.on('pageerror', err => pageErrors.push(err.message))
    page.on('console', msg => {
      if (msg.type() === 'error') {
        const text = msg.text()
        // Ignore Chromium's default network log for our intentional 409/429/500/503 fault injections
        if (/status of (409|429|500|503)\b/.test(text)) return
        consoleErrors.push(text)
      }
    })
    page.on('response', res => {
      const u = new URL(res.url())
      if (u.origin === origin && BASE_PATH && u.pathname.startsWith('/api/')) {
        leakedRootApiRequests.push(u.pathname)
      }
    })

    // Sign in as superadmin
    await page.goto(`${baseUrl}/login`, { waitUntil: 'networkidle' })
    const toggle = page.locator('[data-testid="login-emergency-password-toggle"]')
    if ((await toggle.count()) > 0 && (await page.locator('#login-email').count()) === 0) {
      await toggle.click()
      await page.waitForSelector('#login-email')
    }
    await page.fill('#login-email', 'chen@365d4u.com')
    await page.fill('#login-password', 'secret123')
    await page.click('[data-testid="login-submit"]')
    await page.waitForURL(u => !u.pathname.endsWith('/login'))

    await page.goto(`${baseUrl}/settings/staff`, { waitUntil: 'networkidle' })
    await page.waitForSelector('[data-testid="directory-sync-bar"]')

    const assertZeroBlurAndCleanCopy = async (label: string) => {
      const metrics = await page.evaluate(() => {
        const all = Array.from(document.querySelectorAll('*'))
        let blurCount = 0
        for (const el of all) {
          const cs = getComputedStyle(el)
          const bf = cs.backdropFilter || (cs as unknown as Record<string, string>).webkitBackdropFilter || ''
          if (bf && bf !== 'none') blurCount++
        }
        const text = document.body.innerText
        return {
          blurCount,
          hasMedusa: /Medusa/i.test(text),
          hasOpenId: /ou_super_chen|ou_ops_lin|ou_fin_xie/.test(text),
          hasLegacyCreateAccount: /新建运营台账号|待审绑定新建账号|邮箱创建/.test(text),
          hasEmailInput: document.querySelectorAll('input[type="email"]').length,
        }
      })
      assert.equal(metrics.blurCount, 0, `[${label}] Zero backdrop-blur allowed`)
      assert.equal(metrics.hasMedusa, false, `[${label}] Must not expose Medusa in visible copy`)
      assert.equal(metrics.hasOpenId, false, `[${label}] Must not expose raw openId in visible copy`)
      assert.equal(metrics.hasLegacyCreateAccount, false, `[${label}] Must not show legacy user creation UI`)
      assert.equal(metrics.hasEmailInput, 0, `[${label}] Must not render email creation inputs`)
    }

    await t.test('1. Role Management dual tabs, dept tree + employee shuttle, impact preview, 409 lock & delete', async () => {
      // Switch to Assigned Subjects tab to verify 365d_iam dept tree + employee transfer shuttle
      await page.click('[data-testid="role-subtab-subjects"]')
      await page.waitForSelector('[data-testid="role-subject-transfer"]')
      // Verify string root ID "0", empty dept, and direct/total counts are visible
      await page.waitForSelector('[data-testid="transfer-dept-tree-node-0"]')
      await page.waitForSelector('[data-testid="transfer-dept-tree-node-dept_empty"]')
      const opsCount = await page.locator('[data-testid="transfer-dept-tree-count-dept_ops"]').innerText()
      assert.match(opsCount, /1.*3/, `Expected direct 1 / total 3 on dept_ops, got ${opsCount}`)

      if (CAPTURE_SHOTS) {
        await page.waitForTimeout(150)
        await page.screenshot({ path: ROLES_SHOT, fullPage: false })
      }

      // Create a new role: check permissions + select department & employee via shuttle
      await page.click('[data-testid="role-create-btn"]')
      await page.fill('[data-testid="role-name-input"]', '库存盘点专员')
      await page.fill('[data-testid="role-desc-input"]', '负责全店商品库存核对与调整')
      await page.click('[data-testid="role-perm-checkbox-inventory"]')
      await page.click('[data-testid="role-perm-checkbox-store-settings"]')
      await page.waitForSelector('[data-testid="role-perm-checkbox-contact-channels-edit"]')

      await page.click('[data-testid="role-subtab-subjects"]')
      await page.click('[data-testid="transfer-dept-tree-checkbox-dept_custom"]')
      await page.click('[data-testid="transfer-source-people"]')
      await page.fill('[data-testid="transfer-people-search"]', '谢锋')
      await page.locator('[data-person-name="谢锋"] [role="checkbox"]').click()

      // Inject 409 conflict on the final save after preview succeeds!
      hooks.bumpRevisionBeforeNextWrite = true
      await page.click('[data-testid="role-save-preview-btn"]')
      await page.waitForSelector('[data-testid="impact-preview-dialog"]')
      // Verify impact numbers: 林安, 周明 (from dept_custom), 谢锋 (person) = 3 affected
      const affectedText = await page.locator('[data-testid="preview-stat-affected"]').innerText()
      assert.ok(affectedText.includes('3'), `Expected 3 affected staff, got ${affectedText}`)

      if (CAPTURE_SHOTS) {
        await page.waitForTimeout(150)
        await page.screenshot({ path: PREVIEW_SHOT, fullPage: false })
      }

      // Confirm -> server returns 409 STAFF_ACCESS_CONFLICT!
      await page.click('[data-testid="preview-confirm-btn"]')
      await page.waitForSelector('[data-testid="preview-conflict-alert"]')
      assert.equal(
        await page.locator('[data-testid="preview-confirm-btn"]').isDisabled(),
        true,
        'Confirm button must lock on 409 conflict'
      )

      // Reload latest data while preserving the unsaved draft!
      await page.click('[data-testid="preview-conflict-reload-btn"]')
      await page.waitForSelector('[data-testid="impact-preview-dialog"]', { state: 'detached' })
      assert.equal(
        await page.locator('[data-testid="role-name-input"]').inputValue(),
        '库存盘点专员',
        'Draft name must be preserved after 409 conflict reload'
      )

      // Preview & Confirm again with fresh revision -> succeeds!
      await page.click('[data-testid="role-save-preview-btn"]')
      await page.waitForSelector('[data-testid="impact-preview-dialog"]')
      await page.click('[data-testid="preview-confirm-btn"]')
      await page.waitForSelector('[data-testid="impact-preview-dialog"]', { state: 'detached' })

      // Delete the newly created role -> previews impact -> DELETE with JSON revision
      await page.click('[data-testid="role-delete-btn"]')
      await page.waitForSelector('[data-testid="impact-preview-dialog"]')
      const lostText = await page.locator('[data-testid="preview-stat-lost"]').innerText()
      assert.ok(lostText.includes('-3'), `Expected -3 losing access on delete preview, got ${lostText}`)
      await page.click('[data-testid="preview-confirm-btn"]')
      await page.waitForSelector('[data-testid="impact-preview-dialog"]', { state: 'detached' })

      await assertZeroBlurAndCleanCopy('roles')
    })

    await t.test('2. Employee Permissions table, 3-tab drawer, effective sources, self-guard & force sign-out', async () => {
      await page.click('[data-testid="staff-main-tab-employees"]')
      await page.waitForSelector('[data-testid="employee-table"]')

      // Filter by department tree: 财务中心 -> shows only 谢锋
      await page.click('[data-testid="emp-dept-filter-select-dept_fin"]')
      assert.equal(await page.locator('[data-employee-name="谢锋"]').count(), 1)
      assert.equal(await page.locator('[data-employee-name="林安"]').count(), 0)

      // Back to all members, open 林安 drawer
      await page.click('[data-testid="emp-dept-filter-select-all"]')
      await page.locator('[data-employee-name="林安"]').click()
      await page.waitForSelector('[data-testid="employee-detail-sheet"]')

      // Tab 1: Assign Roles shows personal role (定制顾问) checked AND inherited role (运营专员) read-only!
      assert.equal(
        await page.locator('[data-testid="employee-role-checkbox-role_custom_adv"]').getAttribute('data-state'),
        'checked'
      )
      assert.equal(
        await page.locator('[data-testid="employee-role-checkbox-role_ops_base"]').getAttribute('data-state'),
        'unchecked',
        'Inherited department role must NEVER be pre-checked as a personal role'
      )
      const inheritedText = await page.locator('[data-testid="employee-inherited-roles-section"]').innerText()
      assert.ok(inheritedText.includes('运营专员'), 'Inherited role section should display 运营专员')

      // Tab 3: Effective Permissions & Sources shows 个人直授, 角色：定制顾问, 继承自 运营中心
      await page.click('[data-testid="employee-tab-effective"]')
      await page.waitForSelector('[data-testid="employee-effective-sources-list"]')
      const sourcesText = await page.locator('[data-testid="employee-effective-sources-list"]').innerText()
      assert.ok(sourcesText.includes('个人直授'), `Expected 个人直授 in ${sourcesText}`)
      assert.ok(sourcesText.includes('角色：定制顾问'), `Expected 角色：定制顾问 in ${sourcesText}`)
      assert.ok(sourcesText.includes('继承自 运营中心'), `Expected 继承自 运营中心 in ${sourcesText}`)

      if (CAPTURE_SHOTS) {
        await page.waitForTimeout(150)
        await page.screenshot({ path: EMPLOYEES_SHOT, fullPage: false })
      }

      // Tab 2: Direct Grant -> add 邮件日志 -> preview & save (verifying inherited role is NOT written to roleIds!)
      await page.click('[data-testid="employee-tab-direct"]')
      await page.click('[data-testid="employee-direct-perm-checkbox-email-log"]')
      await page.click('[data-testid="employee-save-preview-btn"]')
      await page.waitForSelector('[data-testid="impact-preview-dialog"]')
      await page.click('[data-testid="preview-confirm-btn"]')
      await page.waitForSelector('[data-testid="impact-preview-dialog"]', { state: 'detached' })

      const lastEmpPut = [...hooks.capturedRequests]
        .reverse()
        .find(r => r.method === 'PUT' && r.pathname === '/admin/staff-access/employees')
      assert.ok(lastEmpPut, 'Expected PUT /employees request')
      const empPayload = lastEmpPut.body.employee as { roleIds: string[] }
      assert.deepEqual(
        empPayload.roleIds,
        ['role_custom_adv'],
        'PUT /employees must keep only personal roleIds and never write back inherited roles'
      )

      // Force sign out employee sessions
      await page.click('[data-testid="employee-revoke-sessions-btn"]')
      await page.waitForSelector('[data-testid="employee-revoke-dialog"]')
      await page.click('[data-testid="employee-revoke-confirm-btn"]')
      await page.waitForSelector('[data-testid="employee-revoke-dialog"]', { state: 'detached' })
      assert.equal(hooks.revokedCalls.length, 1)
      assert.equal(hooks.revokedCalls[0].openId, 'ou_ops_lin')

      // Close drawer & verify self-demotion protection on 陈奕廷
      await page.keyboard.press('Escape')
      await page.waitForSelector('[data-testid="employee-detail-sheet"]', { state: 'detached' })
      await page.locator('[data-employee-name="陈奕廷"]').click()
      await page.waitForSelector('[data-testid="employee-detail-sheet"]')
      await page.click('[data-testid="employee-tab-direct"]')
      assert.equal(
        await page.locator('[data-testid="employee-superadmin-switch"]').isDisabled(),
        true,
        'Super admin switch must be locked for self account'
      )
      await page.keyboard.press('Escape')
      await page.waitForSelector('[data-testid="employee-detail-sheet"]', { state: 'detached' })

      await assertZeroBlurAndCleanCopy('employees')
    })

    await t.test('3. Top Directory Sync bar: 429 cooldown handling and manual sync refresh', async () => {
      // First trigger 429 cooldown -> button locks with countdown
      hooks.nextSyncReturns429 = true
      await page.click('[data-testid="directory-sync-btn"]')
      await page.waitForSelector('[data-testid="directory-sync-notice"]')
      const noticeText = await page.locator('[data-testid="directory-sync-notice"]').innerText()
      assert.ok(noticeText.includes('45'), `Expected 45s cooldown notice, got ${noticeText}`)
      assert.equal(
        await page.locator('[data-testid="directory-sync-btn"]').isDisabled(),
        true,
        'Sync button must disable during cooldown'
      )

      // Reload page cleanly (clears client cooldown override) and perform successful manual sync
      await page.reload({ waitUntil: 'networkidle' })
      await page.waitForSelector('[data-testid="directory-sync-btn"]')
      await page.click('[data-testid="directory-sync-btn"]')
      await page.waitForSelector('[data-testid="directory-sync-notice"]')
      assert.equal(hooks.syncCount, 1)
      assert.equal(
        await page.locator('[data-testid="directory-sync-btn"]').isDisabled(),
        true,
        'Sync button must enter cooldown after successful manual sync'
      )
    })

    await t.test('4. P1-1: Delayed out-of-order employee detail never bleeds into another employee or wipes in-flight edits', async () => {
      await page.click('[data-testid="staff-main-tab-employees"]')
      await page.waitForSelector('[data-testid="employee-table"]')

      // Delay 林安's detail response
      hooks.delayedDetailEnteredPromise = new Promise<void>(resolve => {
        hooks.delayedDetailEnteredResolve = resolve
      })
      hooks.delayEmployeeDetailOpenId = 'ou_ops_lin'

      await page.locator('[data-employee-name="林安"]').click()
      await page.waitForSelector('[data-testid="employee-detail-sheet"]')
      await hooks.delayedDetailEnteredPromise

      // Close 林安 drawer and open 谢锋 BEFORE 林安's response resolves
      await page.keyboard.press('Escape')
      await page.waitForSelector('[data-testid="employee-detail-sheet"]', { state: 'detached' })
      await page.locator('[data-employee-name="谢锋"]').click()
      await page.waitForSelector('[data-testid="employee-detail-sheet"]')

      // Now release 林安's stale delayed response!
      hooks.delayedDetailRelease?.()
      await page.waitForTimeout(150)

      // Sheet must STILL be 谢锋, save button must remain DISABLED (no bleed from 林安!)
      const sheetTitle = await page.locator('[data-testid="employee-detail-sheet"] h2').innerText()
      assert.ok(sheetTitle.includes('谢锋'), `Expected 谢锋 in sheet title, got ${sheetTitle}`)
      assert.equal(
        await page.locator('[data-testid="employee-save-preview-btn"]').isDisabled(),
        true,
        'P1-1: stale 林安 response must never dirty 谢锋 draft'
      )
      assert.equal(
        await page.locator('[data-testid="employee-role-checkbox-role_custom_adv"]').getAttribute('data-state'),
        'unchecked',
        'P1-1: 谢锋 must not receive 林安 custom advisor role'
      )

      // Also verify same-employee in-flight edit is NOT wiped when delayed detail resolves!
      await page.keyboard.press('Escape')
      await page.waitForSelector('[data-testid="employee-detail-sheet"]', { state: 'detached' })
      hooks.delayedDetailEnteredPromise = new Promise<void>(resolve => {
        hooks.delayedDetailEnteredResolve = resolve
      })
      hooks.delayEmployeeDetailOpenId = 'ou_ops_lin'

      await page.locator('[data-employee-name="林安"]').click()
      await page.waitForSelector('[data-testid="employee-detail-sheet"]')
      await hooks.delayedDetailEnteredPromise

      // Toggle a role WHILE 林安 detail is still loading
      await page.click('[data-testid="employee-role-checkbox-role_finance"]')
      assert.equal(
        await page.locator('[data-testid="employee-role-checkbox-role_finance"]').getAttribute('data-state'),
        'checked'
      )

      // Release 林安's detail response -> in-flight toggle MUST remain checked!
      hooks.delayedDetailRelease?.()
      await page.waitForSelector('[data-testid="employee-detail-loading"]', { state: 'detached' })
      assert.equal(
        await page.locator('[data-testid="employee-role-checkbox-role_finance"]').getAttribute('data-state'),
        'checked',
        'P1-1: in-flight checkbox toggle on same employee must not be wiped by detail response'
      )
      await page.keyboard.press('Escape')
      await page.waitForSelector('[data-testid="employee-detail-sheet"]', { state: 'detached' })
    })

    await t.test('5. P1-2: 409 refresh performs 3-way field merge for roles & employees and flags overlapping conflicts', async () => {
      // 5a. Role non-overlapping merge: local adds `inventory`, concurrent admin updates `description`
      await page.click('[data-testid="staff-main-tab-roles"]')
      await page.click('[data-testid="role-item-role_ops_base"]')
      await page.click('[data-testid="role-subtab-permissions"]')
      await page.click('[data-testid="role-perm-checkbox-inventory"]')

      hooks.concurrentHookBeforeNextWrite = () => {
        hooks.mutateRoleConcurrent('role_ops_base', {
          description: '由其他管理员并发更新的运营说明',
        })
      }

      await page.click('[data-testid="role-save-preview-btn"]')
      await page.waitForSelector('[data-testid="impact-preview-dialog"]')
      await page.click('[data-testid="preview-confirm-btn"]')
      await page.waitForSelector('[data-testid="preview-conflict-alert"]')

      // Reload & merge!
      await page.click('[data-testid="preview-conflict-reload-btn"]')
      await page.waitForSelector('[data-testid="impact-preview-dialog"]', { state: 'detached' })
      await page.waitForSelector('[data-testid="role-merge-notice"]')

      // Verify remote description was merged AND local `inventory` remained checked!
      assert.equal(
        await page.locator('[data-testid="role-desc-input"]').inputValue(),
        '由其他管理员并发更新的运营说明',
        'P1-2: concurrent remote role description must be preserved after 409 merge'
      )
      assert.equal(
        await page.locator('[data-testid="role-perm-checkbox-inventory"]').getAttribute('data-state'),
        'checked',
        'P1-2: local inventory permission addition must remain checked after 409 merge'
      )

      // Re-preview & confirm -> PUT payload must contain BOTH remote description AND local inventory
      await page.click('[data-testid="role-save-preview-btn"]')
      await page.waitForSelector('[data-testid="impact-preview-dialog"]')
      await page.click('[data-testid="preview-confirm-btn"]')
      await page.waitForSelector('[data-testid="impact-preview-dialog"]', { state: 'detached' })
      const lastRolePut = [...hooks.capturedRequests]
        .reverse()
        .find(r => r.method === 'PUT' && r.pathname === '/admin/staff-access/roles/role_ops_base')
      assert.ok(lastRolePut)
      const savedRoleBody = lastRolePut.body.role as { description: string; permissions: string[] }
      assert.equal(savedRoleBody.description, '由其他管理员并发更新的运营说明')
      assert.ok(savedRoleBody.permissions.includes('inventory'))

      // 5b. Role overlapping conflict on description -> must prompt operator to resolve before previewing!
      await page.fill('[data-testid="role-desc-input"]', '本地修改冲突说明')
      hooks.concurrentHookBeforeNextWrite = () => {
        hooks.mutateRoleConcurrent('role_ops_base', {
          description: '远端同时修改冲突说明',
        })
      }
      await page.click('[data-testid="role-save-preview-btn"]')
      await page.waitForSelector('[data-testid="impact-preview-dialog"]')
      await page.click('[data-testid="preview-confirm-btn"]')
      await page.waitForSelector('[data-testid="preview-conflict-alert"]')
      await page.click('[data-testid="preview-conflict-reload-btn"]')
      await page.waitForSelector('[data-testid="role-merge-conflicts"]')
      assert.equal(
        await page.locator('[data-testid="role-save-preview-btn"]').isDisabled(),
        true,
        'P1-2: save must stay blocked while overlapping field conflict is unresolved'
      )
      await page.click('[data-testid="role-conflict-use-remote-description"]')
      await page.waitForSelector('[data-testid="role-merge-conflicts"]', { state: 'detached' })
      assert.equal(
        await page.locator('[data-testid="role-desc-input"]').inputValue(),
        '远端同时修改冲突说明'
      )

      // 5c. Employee 409 non-overlapping merge: remote adds direct `orders`, local adds direct `reviews`
      await page.click('[data-testid="staff-main-tab-employees"]')
      await page.locator('[data-employee-name="林安"]').click()
      await page.waitForSelector('[data-testid="employee-detail-sheet"]')
      await page.click('[data-testid="employee-tab-direct"]')
      await page.click('[data-testid="employee-direct-perm-checkbox-reviews"]')

      hooks.concurrentHookBeforeNextWrite = () => {
        hooks.mutateEmployeeDirectConcurrent('ou_ops_lin', ['tracking', 'email-log', 'orders'])
      }

      await page.click('[data-testid="employee-save-preview-btn"]')
      await page.waitForSelector('[data-testid="impact-preview-dialog"]')
      await page.click('[data-testid="preview-confirm-btn"]')
      await page.waitForSelector('[data-testid="preview-conflict-alert"]')

      await page.click('[data-testid="preview-conflict-reload-btn"]')
      await page.waitForSelector('[data-testid="impact-preview-dialog"]', { state: 'detached' })
      await page.waitForSelector('[data-testid="employee-merge-notice"]')

      // Both remote `orders` and local `reviews` MUST be checked!
      assert.equal(
        await page.locator('[data-testid="employee-direct-perm-checkbox-orders"]').getAttribute('data-state'),
        'checked',
        'P1-2: remote direct `orders` grant must merge into employee draft'
      )
      assert.equal(
        await page.locator('[data-testid="employee-direct-perm-checkbox-reviews"]').getAttribute('data-state'),
        'checked',
        'P1-2: local direct `reviews` grant must stay checked after merge'
      )

      await page.click('[data-testid="employee-save-preview-btn"]')
      await page.waitForSelector('[data-testid="impact-preview-dialog"]')
      await page.click('[data-testid="preview-confirm-btn"]')
      await page.waitForSelector('[data-testid="impact-preview-dialog"]', { state: 'detached' })

      const lastEmpPut = [...hooks.capturedRequests]
        .reverse()
        .find(r => r.method === 'PUT' && r.pathname === '/admin/staff-access/employees')
      assert.ok(lastEmpPut)
      const empDirect = (lastEmpPut.body.employee as { directGrant: { permissions: string[] } })
        .directGrant.permissions
      assert.ok(empDirect.includes('orders'), 'PUT /employees must preserve concurrent remote `orders`')
      assert.ok(empDirect.includes('reviews'), 'PUT /employees must include local `reviews`')

      await page.keyboard.press('Escape')
      await page.waitForSelector('[data-testid="employee-detail-sheet"]', { state: 'detached' })
    })

    await t.test('6. P2-1 & P3: Tab switch preserves draft, deleted role exits cleanly, post-save refresh failure keeps saved value, revoke double-click lock', async () => {
      // P2-1 ②: Switch main tabs without losing unsaved role draft
      await page.click('[data-testid="staff-main-tab-roles"]')
      await page.click('[data-testid="role-item-role_custom_adv"]')
      await page.fill('[data-testid="role-desc-input"]', '跨标签保留的定制顾问草稿')
      await page.click('[data-testid="staff-main-tab-employees"]')
      await page.waitForSelector('[data-testid="staff-tab-roles-dirty-dot"]')
      await page.click('[data-testid="staff-main-tab-roles"]')
      assert.equal(
        await page.locator('[data-testid="role-desc-input"]').inputValue(),
        '跨标签保留的定制顾问草稿',
        'P2-1 ②: unsaved role draft must survive switching main tabs'
      )

      // P2-1 ①: Role deleted by another admin -> 409 reload exits old edit mode and shows explicit deleted notice
      hooks.concurrentHookBeforeNextWrite = () => {
        hooks.deleteRoleConcurrent('role_custom_adv')
      }
      await page.click('[data-testid="role-save-preview-btn"]')
      await page.waitForSelector('[data-testid="impact-preview-dialog"]')
      await page.click('[data-testid="preview-confirm-btn"]')
      await page.waitForSelector('[data-testid="preview-conflict-alert"]')
      await page.click('[data-testid="preview-conflict-reload-btn"]')
      await page.waitForSelector('[data-testid="role-deleted-notice"]')
      const deletedNoticeText = await page.locator('[data-testid="role-deleted-notice"]').innerText()
      assert.ok(deletedNoticeText.includes('已被其他管理员删除'), `Unexpected deleted notice: ${deletedNoticeText}`)

      // P2-1 ③: Save succeeds (200) but post-save refresh fails (503) -> keeps newly saved value + shows refresh warning banner
      await page.click('[data-testid="role-item-role_finance"]')
      await page.fill('[data-testid="role-desc-input"]', '保存成功但刷新失败应保留此说明')
      await page.click('[data-testid="role-save-preview-btn"]')
      await page.waitForSelector('[data-testid="impact-preview-dialog"]')
      hooks.failNextDirectoryWith503 = true
      await page.click('[data-testid="preview-confirm-btn"]')
      await page.waitForSelector('[data-testid="impact-preview-dialog"]', { state: 'detached' })
      await page.waitForSelector('[data-testid="staff-post-save-refresh-warning"]')
      assert.equal(
        await page.locator('[data-testid="role-desc-input"]').inputValue(),
        '保存成功但刷新失败应保留此说明',
        'P2-1 ③: editor must keep newly saved value when post-save refresh fails'
      )
      await page.click('[data-testid="staff-post-save-retry-btn"]')
      await page.waitForSelector('[data-testid="staff-post-save-refresh-warning"]', { state: 'detached' })

      // P3: Synchronous ref lock on Force Sign Out -> two same-tick .click() calls issue at most 1 POST
      await page.click('[data-testid="staff-main-tab-employees"]')
      await page.locator('[data-employee-name="林安"]').click()
      await page.waitForSelector('[data-testid="employee-detail-sheet"]')
      await page.click('[data-testid="employee-revoke-sessions-btn"]')
      await page.waitForSelector('[data-testid="employee-revoke-dialog"]')

      const revokeCountBefore = hooks.revokedCalls.length
      hooks.delayRevokeMs = 200
      await page.evaluate(() => {
        const btn = document.querySelector('[data-testid="employee-revoke-confirm-btn"]') as HTMLButtonElement | null
        btn?.click()
        btn?.click()
      })
      await page.waitForSelector('[data-testid="employee-revoke-dialog"]', { state: 'detached' })
      assert.equal(
        hooks.revokedCalls.length - revokeCountBefore,
        1,
        'P3: same-tick double click on force sign out must emit at most 1 revoke POST'
      )
      await page.keyboard.press('Escape')
      await page.waitForSelector('[data-testid="employee-detail-sheet"]', { state: 'detached' })
    })

    await t.test('7. P2-2: Upstream 500 raw Medusa/openId error message is completely sanitized in UI', async () => {
      hooks.failNextDirectoryWith500Raw = 'Medusa user table error, openId=ou_demo_test'
      await page.goto(`${baseUrl}/settings/staff`, { waitUntil: 'networkidle' })
      await page.waitForSelector('[data-testid="staff-load-error"]')
      const errorCardText = await page.locator('[data-testid="staff-load-error"]').innerText()
      assert.ok(errorCardText.includes('服务端处理异常'), `Expected generic 500 message, got: ${errorCardText}`)
      assert.doesNotMatch(errorCardText, /Medusa|user table|openId|ou_demo_test/i)

      // Retry recovers cleanly
      await page.click('[data-testid="staff-error-retry-btn"]')
      await page.waitForSelector('[data-testid="directory-sync-bar"]')
    })

    await t.test('8. R2 P1-1: Late pre-save employee detail response (old revision) never rolls back newly saved permission', async () => {
      await page.click('[data-testid="staff-main-tab-employees"]')
      await page.waitForSelector('[data-testid="employee-table"]')

      // Delay 林安's pre-save detail response (captures old revision WITHOUT `product-reviews`)
      hooks.delayedDetailEnteredPromise = new Promise<void>(resolve => {
        hooks.delayedDetailEnteredResolve = resolve
      })
      hooks.delayEmployeeDetailOpenId = 'ou_ops_lin'

      await page.locator('[data-employee-name="林安"]').click()
      await page.waitForSelector('[data-testid="employee-detail-sheet"]')
      await hooks.delayedDetailEnteredPromise

      // While pre-save detail is still in flight, check `product-reviews` and SAVE!
      await page.click('[data-testid="employee-tab-direct"]')
      await page.click('[data-testid="employee-direct-perm-checkbox-product-reviews"]')
      await page.click('[data-testid="employee-save-preview-btn"]')
      await page.waitForSelector('[data-testid="impact-preview-dialog"]')
      await page.click('[data-testid="preview-confirm-btn"]')
      await page.waitForSelector('[data-testid="impact-preview-dialog"]', { state: 'detached' })

      // Confirm `product-reviews` is checked after save
      assert.equal(
        await page.locator('[data-testid="employee-direct-perm-checkbox-product-reviews"]').getAttribute('data-state'),
        'checked'
      )

      // Now release the stale pre-save detail response (old revision without `product-reviews`)!
      hooks.delayedDetailRelease?.()
      await page.waitForTimeout(200)

      // MUST STILL be checked (never rolled back by stale pre-save detail!)
      assert.equal(
        await page.locator('[data-testid="employee-direct-perm-checkbox-product-reviews"]').getAttribute('data-state'),
        'checked',
        'R2 P1-1: late pre-save detail response must NEVER uncheck newly saved product-reviews'
      )
      await page.keyboard.press('Escape')
      await page.waitForSelector('[data-testid="employee-detail-sheet"]', { state: 'detached' })
    })

    await t.test('9. R2 P1-2: Repeated refresh preserves unresolved conflicts, and sync+503 readback pauses save until full merge', async () => {
      // 9a. Repeated Refresh MUST NOT clear unresolved same-field conflict!
      await page.click('[data-testid="staff-main-tab-roles"]')
      await page.click('[data-testid="role-item-role_ops_base"]')
      await page.fill('[data-testid="role-desc-input"]', '本地待决冲突说明')
      hooks.concurrentHookBeforeNextWrite = () => {
        hooks.mutateRoleConcurrent('role_ops_base', {
          description: '远端并发冲突说明',
        })
      }
      await page.click('[data-testid="role-save-preview-btn"]')
      await page.waitForSelector('[data-testid="impact-preview-dialog"]')
      await page.click('[data-testid="preview-confirm-btn"]')
      await page.waitForSelector('[data-testid="preview-conflict-alert"]')
      await page.click('[data-testid="preview-conflict-reload-btn"]')
      await page.waitForSelector('[data-testid="role-merge-conflicts"]')

      // Click top 「刷新列表」 WITHOUT picking a conflict resolution -> conflict MUST remain & save MUST stay disabled!
      await page.click('[data-testid="staff-refresh-btn"]')
      await page.waitForTimeout(250)
      await page.waitForSelector('[data-testid="role-merge-conflicts"]')
      assert.equal(
        await page.locator('[data-testid="role-save-preview-btn"]').isDisabled(),
        true,
        'R2 P1-2: second refresh must NOT clear unresolved conflict or unlock save'
      )
      // Resolve explicitly
      await page.click('[data-testid="role-conflict-use-remote-description"]')
      await page.waitForSelector('[data-testid="role-merge-conflicts"]', { state: 'detached' })

      // 9b. Manual sync 200 + directory readback 503 MUST pause save until full snapshot merges!
      hooks.clearSyncCooldown()
      await page.reload({ waitUntil: 'networkidle' })
      await page.waitForSelector('[data-testid="directory-sync-bar"]')
      await page.click('[data-testid="role-item-role_ops_base"]')
      await page.click('[data-testid="role-subtab-permissions"]')
      await page.click('[data-testid="role-perm-checkbox-tracking"]')

      // Concurrent admin updates description + adds email-log; sync succeeds (200) but follow-up GET /directory returns 503!
      hooks.mutateRoleConcurrent('role_ops_base', {
        description: '同步期间他人更新的说明',
        permissions: ['orders', 'products', 'customers', 'inventory', 'email-log'],
      })
      hooks.failNextDirectoryWith503 = true
      await page.click('[data-testid="directory-sync-btn"]')
      await page.waitForSelector('[data-testid="staff-post-save-refresh-warning"]')

      // Preview & save MUST be locked while full readback has not succeeded!
      assert.equal(
        await page.locator('[data-testid="role-save-preview-btn"]').isDisabled(),
        true,
        'R2 P1-2: save must be paused after sync 200 + readback 503 so stale draft cannot overwrite concurrent edits'
      )

      // Click 「立即刷新」 -> full snapshot loads & 3-way merges remote description + email-log + local tracking!
      await page.click('[data-testid="staff-post-save-retry-btn"]')
      await page.waitForSelector('[data-testid="staff-post-save-refresh-warning"]', { state: 'detached' })
      // R3: Top sync bar must also clear the stale 「已暂停保存」 warning notice once retry succeeds!
      assert.equal(
        await page.locator('[data-testid="directory-sync-notice"]').count(),
        0,
        'R3: residual top sync warning notice must clear after retry refresh succeeds'
      )
      assert.equal(
        await page.locator('[data-testid="role-desc-input"]').inputValue(),
        '同步期间他人更新的说明'
      )
      assert.equal(
        await page.locator('[data-testid="role-perm-checkbox-email-log"]').getAttribute('data-state'),
        'checked'
      )
      assert.equal(
        await page.locator('[data-testid="role-perm-checkbox-tracking"]').getAttribute('data-state'),
        'checked'
      )
      assert.equal(
        await page.locator('[data-testid="role-save-preview-btn"]').isDisabled(),
        false
      )
      await page.click('[data-testid="role-reset-btn"]')
    })

    await t.test('10. R2 P2-1: Saving an employee in Employee tab preserves selected role & unsaved role draft', async () => {
      await page.click('[data-testid="staff-main-tab-roles"]')
      await page.click('[data-testid="role-item-role_finance"]')
      await page.fill('[data-testid="role-desc-input"]', '切页保存员工后仍须保留的财务角色草稿')
      await page.waitForSelector('[data-testid="role-dirty-badge"]')

      // Switch to Employee tab and save a direct grant on 谢锋
      await page.click('[data-testid="staff-main-tab-employees"]')
      await page.locator('[data-employee-name="谢锋"]').click()
      await page.waitForSelector('[data-testid="employee-detail-sheet"]')
      await page.click('[data-testid="employee-tab-direct"]')
      await page.click('[data-testid="employee-direct-perm-checkbox-manage_payment_limit"]')
      await page.click('[data-testid="employee-save-preview-btn"]')
      await page.waitForSelector('[data-testid="impact-preview-dialog"]')
      await page.click('[data-testid="preview-confirm-btn"]')
      await page.waitForSelector('[data-testid="impact-preview-dialog"]', { state: 'detached' })
      await page.keyboard.press('Escape')
      await page.waitForSelector('[data-testid="employee-detail-sheet"]', { state: 'detached' })

      // Switch back to Role tab -> MUST STILL have role_finance selected with its unsaved draft intact!
      await page.click('[data-testid="staff-main-tab-roles"]')
      assert.equal(
        await page.locator('[data-testid="role-name-input"]').inputValue(),
        '财务对账',
        'R2 P2-1: saving an employee must NEVER reset the selected role in Role Management tab'
      )
      assert.equal(
        await page.locator('[data-testid="role-desc-input"]').inputValue(),
        '切页保存员工后仍须保留的财务角色草稿',
        'R2 P2-1: saving an employee must NEVER clear unsaved role description draft'
      )
      await page.waitForSelector('[data-testid="role-dirty-badge"]')
    })

    await t.test('11. R3 P1-2: Role PUT v3 followed by post-save readback v4 merges concurrent description B so next save never reverts to A', async () => {
      await page.click('[data-testid="staff-main-tab-roles"]')
      await page.click('[data-testid="role-item-role_ops_base"]')
      await page.fill('[data-testid="role-desc-input"]', '说明A_本次保存')

      // Right after PUT commits v3 with 说明A_本次保存 (before client post-save readback runs),
      // simulate another admin updating description to 说明B_并发更新 at v4!
      hooks.afterNextRolePutHook = () => {
        hooks.mutateRoleConcurrent('role_ops_base', {
          description: '说明B_并发更新',
        })
      }

      await page.click('[data-testid="role-save-preview-btn"]')
      await page.waitForSelector('[data-testid="impact-preview-dialog"]')
      await page.click('[data-testid="preview-confirm-btn"]')
      await page.waitForSelector('[data-testid="impact-preview-dialog"]', { state: 'detached' })

      // Post-save readback returned v4 with 说明B_并发更新 -> editor MUST update to B (not stay on A)!
      await page.waitForFunction(
        () =>
          (document.querySelector('[data-testid="role-desc-input"]') as HTMLTextAreaElement | null)
            ?.value === '说明B_并发更新'
      )
      assert.equal(
        await page.locator('[data-testid="role-dirty-badge"]').count(),
        0,
        'R3 P1-2: editor should be cleanly synced to v4 description B with no false dirty badge'
      )

      // Now only check `reviews`, preview and save -> BOTH preview and PUT must preserve 说明B_并发更新!
      await page.click('[data-testid="role-subtab-permissions"]')
      await page.click('[data-testid="role-perm-checkbox-reviews"]')
      await page.click('[data-testid="role-save-preview-btn"]')
      await page.waitForSelector('[data-testid="impact-preview-dialog"]')
      await page.click('[data-testid="preview-confirm-btn"]')
      await page.waitForSelector('[data-testid="impact-preview-dialog"]', { state: 'detached' })

      const lastPreview = [...hooks.capturedRequests]
        .reverse()
        .find(r => r.method === 'POST' && r.pathname === '/admin/staff-access/preview')
      const lastPut = [...hooks.capturedRequests]
        .reverse()
        .find(r => r.method === 'PUT' && r.pathname === '/admin/staff-access/roles/role_ops_base')
      assert.ok(lastPreview && lastPut)
      assert.equal(
        (lastPreview.body.role as { description: string }).description,
        '说明B_并发更新',
        'R3 P1-2: next preview must carry concurrent description B, never stale A'
      )
      assert.equal(
        (lastPut.body.role as { description: string }).description,
        '说明B_并发更新',
        'R3 P1-2: next PUT must preserve concurrent description B, never revert to A'
      )
      assert.ok(
        (lastPut.body.role as { permissions: string[] }).permissions.includes('reviews'),
        'R3 P1-2: next PUT must include newly checked reviews permission'
      )
    })

    assert.deepEqual(leakedRootApiRequests, [], `Leaked root /api requests: ${JSON.stringify(leakedRootApiRequests)}`)
    assert.deepEqual(pageErrors, [], `Unexpected page errors: ${JSON.stringify(pageErrors)}`)
    assert.deepEqual(consoleErrors, [], `Unexpected console errors: ${JSON.stringify(consoleErrors)}`)

    await context.close()
  } finally {
    await browser.close()
    if (nextProc && !nextProc.killed) {
      nextProc.kill('SIGTERM')
      await new Promise(r => setTimeout(r, 300))
      if (!nextProc.killed) nextProc.kill('SIGKILL')
    }
    await new Promise<void>(resolve => mockServer.close(() => resolve()))
  }
})
