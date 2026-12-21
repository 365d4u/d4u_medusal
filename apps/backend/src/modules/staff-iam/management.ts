import { randomUUID } from 'node:crypto'
import { z } from '@medusajs/framework/zod'
import { STAFF_PERMISSION_CODES, type StaffChange, type StaffDirectGrant, type StaffPreview,
  type StaffRole, type StaffEmployeeDetail, type StaffRoleDetail, type StaffVersioned } from '../../shared/contracts'
import type { Connection } from '../customization/store'
import type { IamConfig } from './config'
import { assigned, effective, employee, readDirectory, type Directory } from './access'
import { audit, bumpRevision, invalidatePeople, lockDirectory, scoped, scopeValues, transaction } from './store'

const id = z.string().min(1).max(512).refine(value => value.trim() === value && !/[\x00-\x1f]/.test(value))
const unique = (values: string[]) => values.length === new Set(values).size
const permissions = z.array(z.enum(STAFF_PERMISSION_CODES)).refine(unique)
export const grantInput = z.object({ permissions,isSuperAdmin:z.boolean() }).strict()
const employeeInput = z.object({ roleIds:z.array(id).refine(unique),directGrant:grantInput }).strict()
const roleInput = z.object({
  name:z.string().trim().min(1).max(100),description:z.string().trim().max(1000),permissions,
  subjects:z.array(z.object({ type:z.enum(['department','person']),id }).strict())
    .refine(items => unique(items.map(item => item.type+':'+item.id))),
}).strict()
const revision = id
export const employeeLookup = z.object({openId:id}).strict()
export const revokeInput = employeeLookup.extend({revision}).strict()
export const changeInput = z.discriminatedUnion('action',[
  z.object({ action:z.literal('createRole'),role:roleInput,revision }).strict(),
  z.object({ action:z.literal('updateRole'),roleId:id,role:roleInput,revision }).strict(),
  z.object({ action:z.literal('deleteRole'),roleId:id,revision }).strict(),
  z.object({ action:z.literal('updateEmployee'),openId:id,employee:employeeInput,revision }).strict(),
])

export class AccessError extends Error {
  constructor(readonly status: number, message: string, readonly revision?: string) { super(message) }
}
export function requireAdmin(directory: Directory, actor: string) {
  const self = [...directory.people.values()].find(p => p.userId === actor)
  if (!actor || !self || !effective(directory,self).isSuperAdmin)
    throw new AccessError(403,'Only a super administrator may manage staff access')
  return self
}
function checkVersion(directory: Directory, expected: string) {
  if (expected !== directory.revision) throw new AccessError(409,'Access changed. Reload and preview again.',directory.revision)
}
export function lookup<T>(value: T | undefined): T {
  if (!value) throw new AccessError(404,'Staff access record not found')
  return value
}

function plan(before: Directory, change: StaffChange, actor: string) {
  checkVersion(before,change.revision)
  const after = { ...before, people:new Map(before.people),roles:[...before.roles] }
  if (change.action === 'updateEmployee') {
    const p = lookup(before.people.get(change.openId))
    const { roleIds,directGrant } = change.employee
    if (p.userId === actor && !directGrant.isSuperAdmin)
      throw new AccessError(400,'Another administrator must remove your administrator access')
    if (p.status !== 'active' && (roleIds.length || directGrant.isSuperAdmin || directGrant.permissions.length))
      throw new AccessError(400,'Only active employees can receive access')
    if (roleIds.some(id => !before.roles.some(role => role.id === id))) throw new AccessError(400,'Unknown role')
    after.people.set(p.openId,{...p,directGrant})
    after.roles = before.roles.map(r => {
      const subjects = r.subjects.filter(s => s.type !== 'person' || s.id !== p.openId)
      if (roleIds.includes(r.id)) subjects.push({ type:'person',id:p.openId })
      return { ...r,subjects }
    })
    return { after,target:p.openId }
  }
  const previous = change.action === 'createRole' ? undefined : lookup(before.roles.find(r => r.id === change.roleId))
  const target = previous?.id ?? randomUUID()
  after.roles = after.roles.filter(r => r.id !== target)
  if (change.action !== 'deleteRole') {
    const role: StaffRole = { ...change.role,id:target }
    if (after.roles.some(r => r.name === role.name)) throw new AccessError(400,'Role name already in use')
    for (const s of role.subjects) {
      const retained = previous?.subjects.some(old => old.type === s.type && old.id === s.id)
      if (!retained && (s.type === 'department' ? !before.departments.has(s.id) : before.people.get(s.id)?.status !== 'active'))
        throw new AccessError(400,'Unknown or inactive assignment')
    }
    after.roles.push(role)
  }
  return { after,target }
}

export function impact(before: Directory, after: Directory) {
  const preview: StaffPreview = { revision:before.revision,totalAffected:0,totalGained:0,totalLost:0,affected:[] }
  const changed: string[] = []
  for (const p of before.people.values()) {
    const old = effective(before,p), next = effective(after,after.people.get(p.openId)!)
    const added = next.permissions.filter(c => !old.permissions.includes(c))
    const removed = old.permissions.filter(c => !next.permissions.includes(c))
    const gained = added.length || (!old.isSuperAdmin && next.isSuperAdmin)
    const lost = removed.length || (old.isSuperAdmin && !next.isSuperAdmin)
    if (!gained && !lost) continue
    changed.push(p.openId)
    preview.totalAffected++
    if (gained) preview.totalGained++
    if (lost) preview.totalLost++
    if (preview.affected.length < 100) preview.affected.push({openId:p.openId,name:p.name,
      added,removed,superAdminBefore:old.isSuperAdmin,superAdminAfter:next.isSuperAdmin})
  }
  return { preview,changed }
}

export async function saveGrant(db: Connection, config: IamConfig, openId: string, grant: StaffDirectGrant) {
  await db.query(`INSERT INTO d4u_staff_direct_grant(upstream_provider,upstream_app_id,open_id,is_super_admin,permissions)
    VALUES($1,$2,$3,$4,$5) ON CONFLICT(upstream_provider,upstream_app_id,open_id) DO UPDATE SET
    is_super_admin=excluded.is_super_admin,permissions=excluded.permissions`,
    [...scopeValues(config),openId,grant.isSuperAdmin,grant.permissions])
}

async function saveRole(db: Connection, config: IamConfig, target: string, role?: StaffRole) {
  const args = [...scopeValues(config),target]
  if (!role) {
    await db.query(`DELETE FROM d4u_staff_role WHERE ${scoped} AND id=$3`,args)
    return
  }
  await db.query(`INSERT INTO d4u_staff_role(upstream_provider,upstream_app_id,id,name,description)
    VALUES($1,$2,$3,$4,$5) ON CONFLICT(upstream_provider,upstream_app_id,id) DO UPDATE SET
    name=excluded.name,description=excluded.description`,[...args,role.name,role.description])
  await db.query(`DELETE FROM d4u_staff_role_permission WHERE ${scoped} AND role_id=$3`,args)
  await db.query(`DELETE FROM d4u_staff_role_subject WHERE ${scoped} AND role_id=$3`,args)
  await db.query(`INSERT INTO d4u_staff_role_permission SELECT $1,$2,$3,unnest($4::text[])`,[...args,role.permissions])
  await db.query(`INSERT INTO d4u_staff_role_subject SELECT $1,$2,$3,type,id
    FROM jsonb_to_recordset($4) AS s(type text,id text)`,[...args,JSON.stringify(role.subjects)])
}

export async function changeAccess(config: IamConfig, actor: string, change: StaffChange, previewOnly: boolean):
  Promise<StaffPreview | StaffRoleDetail | StaffEmployeeDetail | StaffVersioned> {
  return transaction(async db => {
    if (!previewOnly) await lockDirectory(db,config)
    const before = await readDirectory(db,config)
    requireAdmin(before,actor)
    const { after,target } = plan(before,change,actor)
    const { preview,changed } = impact(before,after)
    if (previewOnly) return preview
    const role = after.roles.find(r => r.id === target)
    if (change.action === 'updateEmployee') {
      const args = [...scopeValues(config),target]
      await saveGrant(db,config,target,change.employee.directGrant)
      await db.query(`DELETE FROM d4u_staff_role_subject WHERE ${scoped} AND subject_type='person' AND subject_id=$3`,args)
      await db.query(`INSERT INTO d4u_staff_role_subject SELECT $1,$2,unnest($4::text[]),'person',$3`,
        [...args,change.employee.roleIds])
    } else await saveRole(db,config,target,role)
    await invalidatePeople(db,config,changed)
    await bumpRevision(db,config)
    const previous = change.action === 'updateEmployee'
      ? { directGrant:before.people.get(target)!.directGrant, roleIds:before.roles.filter(r => assigned(r,target)).map(r => r.id) }
      : before.roles.find(r => r.id === target)
    await audit(db,config,actor,change.action,target,{ previous,change,totalAffected:preview.totalAffected })
    const saved = await readDirectory(db,config)
    const revision = saved.revision
    if (change.action === 'updateEmployee') return { revision,employee:employee(saved,saved.people.get(target)!) }
    return role ? { revision,role } : { revision }
  })
}

export async function revokeEmployee(config: IamConfig, actor: string, openId: string, expected: string) {
  return transaction(async db => {
    await lockDirectory(db,config)
    const directory = await readDirectory(db,config)
    requireAdmin(directory,actor)
    checkVersion(directory,expected)
    lookup(directory.people.get(openId))
    const revoked = await invalidatePeople(db,config,[openId],'administrator')
    await bumpRevision(db,config)
    await audit(db,config,actor,'employee.revoke',openId,{revoked})
    return { revoked,revision:(await readDirectory(db,config)).revision }
  })
}
