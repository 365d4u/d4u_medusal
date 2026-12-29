import { STAFF_PERMISSION_CODES, type StaffDepartment, type StaffDepartmentNode, type StaffDirectGrant,
  type StaffDirectorySync, type StaffEffectiveAccess, type StaffEmployee, type StaffPermission,
  type StaffPermissionSource, type StaffRole } from '../../shared/contracts'
import type { Connection, Row } from '../customization/store'
import type { IamConfig } from './config'
import { scopeValues, scoped } from './store'

export type Person = Omit<StaffEmployee,'effective'|'roleIds'>
export interface Directory {
  revision: string
  sync: StaffDirectorySync
  departments: Map<string,StaffDepartment>
  people: Map<string,Person>
  roles: StaffRole[]
}

export function lineage(id: string, departments: Map<string, Pick<StaffDepartment,'parentId'>>) {
  const visited = new Set<string>()
  let current: string | null = id
  while (current !== null && departments.has(current) && !visited.has(current)) {
    visited.add(current)
    current = departments.get(current)!.parentId
  }
  return [...visited]
}

export function ancestors(direct: string[], departments: Map<string, Pick<StaffDepartment,'parentId'>>) {
  const ids = new Set(direct)
  for (const id of direct) for (const parent of lineage(id, departments)) ids.add(parent)
  return [...ids].slice(direct.length)
}

// Break only the display edge closing a cycle. Authorization uses the original graph.
export function departmentTree(departments: Map<string,StaffDepartment>) {
  const nodes = new Map<string,StaffDepartmentNode>()
  for (const item of departments.values()) nodes.set(item.id, { ...item, children: [] })
  const roots: StaffDepartmentNode[] = []
  for (const node of nodes.values()) {
    const parent = node.parentId === null ? undefined : nodes.get(node.parentId)
    if (!parent || lineage(parent.id, nodes).includes(node.id)) {
      node.parentId = null
      roots.push(node)
    } else parent.children.push(node)
  }
  return roots
}

const iso = (date: string | Date | null) => date ? new Date(date).toISOString() : null
export function syncStatus(state: Row, config: IamConfig): StaffDirectorySync {
  const fresh = state.directory_fresh === true
  return {
    upstreamProvider: 'feishu', upstreamAppId: config.appId, directoryFresh: fresh,
    departmentAccessEnabled: fresh && !!state.last_trusted_at &&
      Date.now() - Date.parse(state.last_trusted_at) < config.maxAgeSeconds * 1000,
    snapshotAt: iso(state.snapshot_at), lastSyncedAt: iso(state.last_synced_at),
    lastTrustedAt: iso(state.last_trusted_at), nextSyncAt: iso(state.next_sync_at),
    manualSyncAfter: iso(state.manual_sync_after), consecutiveFailures: state.failures ?? 0,
    lastError: state.last_error ?? null, maxAgeSeconds: config.maxAgeSeconds,
  }
}

export const noGrant = (): StaffDirectGrant => ({ isSuperAdmin:false, permissions:[] })

// A single statement gives the request one coherent snapshot. On the hot path select only
// the requested employee and the subjects that can apply to them, never the full roster.
export async function readDirectory(db: Connection, config: IamConfig, openId?: string): Promise<Directory> {
  const { rows:[data] } = await db.query(`WITH
    bindings AS (SELECT upstream_subject AS open_id,user_id,last_login_at,permission_version,display_name,avatar_url
      FROM d4u_staff_iam_binding WHERE ${scoped} AND issuer=$3 AND ($4::text IS NULL OR upstream_subject=$4)),
    employees AS (SELECT * FROM d4u_staff_directory_employee WHERE ${scoped} AND ($4::text IS NULL OR open_id=$4)),
    grants AS (SELECT * FROM d4u_staff_direct_grant WHERE ${scoped} AND ($4::text IS NULL OR open_id=$4)),
    ids AS (SELECT open_id FROM employees WHERE listed UNION SELECT open_id FROM grants
      UNION SELECT open_id FROM bindings UNION SELECT subject_id FROM d4u_staff_role_subject
      WHERE ${scoped} AND subject_type='person' AND ($4::text IS NULL OR subject_id=$4)),
    members AS (SELECT open_id,array_agg(department_id ORDER BY department_id) AS departments
      FROM d4u_staff_directory_membership WHERE ${scoped} AND ($4::text IS NULL OR open_id=$4) GROUP BY open_id),
    people AS (SELECT i.open_id,e.name,e.listed,e.departed,e.memberships_known,m.departments,
      e.avatar_url,b.display_name,b.avatar_url AS login_avatar,b.user_id,b.last_login_at,b.permission_version,
      g.permissions,g.is_super_admin FROM ids i LEFT JOIN employees e USING(open_id)
      LEFT JOIN bindings b USING(open_id) LEFT JOIN grants g USING(open_id) LEFT JOIN members m USING(open_id)),
    departments AS (SELECT id,name,parent_id AS "parentId",direct_member_count AS "directMemberCount",
      total_member_count AS "totalMemberCount" FROM d4u_staff_directory_department WHERE ${scoped}),
    permissions AS (SELECT role_id,array_agg(permission_code ORDER BY permission_code) AS codes
      FROM d4u_staff_role_permission WHERE ${scoped} GROUP BY role_id),
    subjects AS (SELECT role_id,json_agg(json_build_object('type',subject_type,'id',subject_id)
      ORDER BY subject_type,subject_id) AS targets FROM d4u_staff_role_subject
      WHERE ${scoped} AND ($4::text IS NULL OR subject_type='department' OR subject_id=$4) GROUP BY role_id),
    roles AS (SELECT r.id,r.name,r.description,coalesce(p.codes,'{}') AS permissions,coalesce(s.targets,'[]') AS subjects
      FROM (SELECT * FROM d4u_staff_role WHERE ${scoped}) r LEFT JOIN permissions p ON p.role_id=r.id
      LEFT JOIN subjects s ON s.role_id=r.id WHERE ($4::text IS NULL OR s.role_id IS NOT NULL))
    SELECT (SELECT row_to_json(st) FROM d4u_staff_directory_state st WHERE ${scoped}) AS state,
      (SELECT json_agg(people ORDER BY open_id) FROM people) AS people,
      (SELECT json_agg(departments ORDER BY id) FROM departments) AS departments,
      (SELECT json_agg(roles ORDER BY name,id) FROM roles) AS roles`,
    [...scopeValues(config),config.issuer,openId ?? null])
  const sync = syncStatus(data.state ?? {},config)
  const departments = new Map<string,StaffDepartment>()
  for (const d of data.departments ?? []) departments.set(d.id,d)
  const people = new Map<string,Person>()
  for (const p of data.people ?? []) {
    const known = !!(p.listed && p.memberships_known)
    const direct = known ? p.departments ?? [] : []
    people.set(p.open_id,{
      openId:p.open_id, name:p.name ?? p.display_name ?? '', avatarUrl:p.avatar_url ?? p.login_avatar,
      departmentIds:direct, ancestorDepartmentIds:ancestors(direct,departments), membershipsKnown:known,
      status:p.departed ? 'departed' : p.listed ? 'active' : 'unlisted',
      userId:p.user_id, lastLoginAt:iso(p.last_login_at), permissionVersion:p.permission_version,
      directGrant:{ isSuperAdmin:!!p.is_super_admin, permissions:p.permissions ?? [] },
    })
  }
  // A stale response may still remove a person or invalidate their memberships.
  // Project counts from the remaining trusted rows without overwriting the saved snapshot.
  if (openId === undefined && !sync.directoryFresh) {
    for (const d of departments.values()) d.directMemberCount = d.totalMemberCount = 0
    for (const p of people.values()) {
      for (const id of p.departmentIds) departments.get(id)!.directMemberCount++
      for (const id of [...p.departmentIds,...p.ancestorDepartmentIds]) departments.get(id)!.totalMemberCount++
    }
  }
  // A timeout can change the impact of an edit without a write to any table.
  const revision = (data.state?.revision ?? 'empty') + (sync.departmentAccessEnabled ? '.fresh' : '.stale')
  return { revision, sync, departments, people, roles:data.roles ?? [] }
}

export function assigned(role: StaffRole, openId: string) {
  return role.subjects.some(s => s.type === 'person' && s.id === openId)
}

// Direct and role grants use the same exact allowlist. In particular,
// contact-channels-edit never expands into store-settings or a finance role.
const knownPermissions = new Set<StaffPermission>(STAFF_PERMISSION_CODES)

export function effective(directory: Directory, person: Person): StaffEffectiveAccess {
  const sources: StaffEffectiveAccess['sources'] = {}
  const isSuperAdmin = person.status !== 'departed' && person.directGrant.isSuperAdmin
  function add(codes: readonly StaffPermission[], source: StaffPermissionSource) {
    for (const code of codes) if (knownPermissions.has(code)) (sources[code] ??= []).push(source)
  }
  if (isSuperAdmin) add(STAFF_PERMISSION_CODES,{ type:'super_admin' })
  if (person.status === 'active' || isSuperAdmin) {
    add(person.directGrant.permissions,{ type:'direct' })
    const paths = directory.sync.departmentAccessEnabled && person.membershipsKnown
      ? person.departmentIds.map(id => lineage(id,directory.departments)) : []
    for (const role of directory.roles) {
      if (assigned(role,person.openId)) add(role.permissions,{ type:'person',roleId:role.id })
      for (const s of role.subjects) if (s.type === 'department') {
        for (const path of paths) if (path.includes(s.id))
          add(role.permissions,{ type:'department',roleId:role.id,departmentId:s.id,viaDepartmentId:path[0] })
      }
    }
  }
  if (sources.products && !isSuperAdmin)
    sources['catalog-read'] = [...(sources['catalog-read'] ?? []), ...sources.products]
  if (!isSuperAdmin && (sources['stories-edit'] || sources['stories-publish']))
    sources['stories-read'] = [...(sources['stories-read'] ?? []), ...(sources['stories-edit'] ?? []),
      ...(sources['stories-publish'] ?? [])]
  // add() shares one source object across all permissions from the same grant.
  if (!isSuperAdmin && sources['for-you-manage'])
    sources['for-you-select'] = [...new Set([...(sources['for-you-select'] ?? []), ...sources['for-you-manage']])]
  if (!isSuperAdmin && (sources['pay-cli-create'] || sources['pay-cli-manage']))
    sources['pay-cli-read'] = [...new Set([...(sources['pay-cli-read'] ?? []), ...(sources['pay-cli-create'] ?? []),
      ...(sources['pay-cli-manage'] ?? [])])]
  const permissions = STAFF_PERMISSION_CODES.filter(code => sources[code])
  return { enabled:!!permissions.length,isSuperAdmin,permissions,sources }
}

// CLI-only grants remain visible in role previews but cannot enable browser access.
const cliOnlyPermissions = new Set<StaffPermission>([
  'for-you-select', 'for-you-manage',
  'content-read', 'catalog-read', 'stories-read', 'stories-edit', 'stories-publish',
  'pay-cli-read', 'pay-cli-create', 'pay-cli-manage',
])

export function hasAdminAccess(access: StaffEffectiveAccess) {
  return access.isSuperAdmin || access.permissions.some(code => !cliOnlyPermissions.has(code))
}

export function employee(directory: Directory, p: Person): StaffEmployee {
  return { ...p,roleIds:directory.roles.filter(r => assigned(r,p.openId)).map(r => r.id),
    effective:effective(directory,p) }
}
