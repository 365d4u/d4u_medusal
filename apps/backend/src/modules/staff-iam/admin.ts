import type { AuthenticatedMedusaRequest, MedusaResponse } from '@medusajs/framework/http'
import { STAFF_PERMISSION_CODES, type StaffDirectory, type StaffEmployees, type StaffRoles } from '../../shared/contracts'
import { departmentTree, employee, readDirectory } from './access'
import { iamConfig, iamEnabled } from './config'
import { syncDirectory } from './directory'
import { AccessError, changeAccess, changeInput, lookup, requireAdmin, revokeEmployee, employeeLookup, revokeInput } from './management'
import { pool } from './store'

type Operation = 'directory' | 'sync' | 'roles' | 'role' | 'employees' | 'employee' | 'revoke'
  | 'createRole' | 'updateRole' | 'deleteRole' | 'updateEmployee' | 'preview'

export function staffEndpoint(operation: Operation) {
  return async (req: AuthenticatedMedusaRequest,res: MedusaResponse) => {
    res.setHeader('Cache-Control','private, no-store')
    if (!iamEnabled()) return res.sendStatus(404)
    try {
      const config = iamConfig()
      const actor = req.auth_context?.actor_id
      if (req.auth_context?.actor_type !== 'user' || !actor) throw new AccessError(401,'Sign in required')
      const { roleId } = req.params
      if (operation === 'revoke') {
        const parsed = revokeInput.safeParse(req.body)
        if (!parsed.success) throw new AccessError(400,'Expected revision')
        return res.json(await revokeEmployee(config,actor,parsed.data.openId,parsed.data.revision))
      }
      if (['createRole','updateRole','deleteRole','updateEmployee','preview'].includes(operation)) {
        const body = req.body as Record<string,unknown>
        if (operation !== 'preview' && (!body || typeof body !== 'object' ||
          ['action','roleId'].some(k => k in body))) throw new AccessError(400,'Invalid access request')
        const input = operation === 'preview' ? body : { ...body,action:operation,...req.params }
        const parsed = changeInput.safeParse(input)
        if (!parsed.success) throw new AccessError(400,'Invalid access request')
        return res.json(await changeAccess(config,actor,parsed.data,operation === 'preview'))
      }
      const directory = await readDirectory(pool(),config)
      requireAdmin(directory,actor)
      const { revision,sync,roles,people,departments } = directory
      switch (operation) {
        case 'sync': {
          const result = await syncDirectory(config,actor)
          if (result.status === 200) return res.json(result.result)
          res.setHeader('Retry-After',String(result.retryAfter))
          return res.status(result.status).json({ code:result.status === 429 ? 'DIRECTORY_COOLDOWN' : 'DIRECTORY_UNAVAILABLE',
            retryAfter:result.retryAfter })
        }
        case 'directory':
          return res.json({ revision,sync,departments:departmentTree(departments),
            people:[...people.values()].filter(p => p.status === 'active').map(
              ({openId,name,avatarUrl,membershipsKnown,departmentIds,ancestorDepartmentIds}) =>
                ({openId,name,avatarUrl,membershipsKnown,departmentIds,ancestorDepartmentIds})) } satisfies StaffDirectory)
        case 'roles': return res.json({ revision,roles,permissionCodes:STAFF_PERMISSION_CODES } satisfies StaffRoles)
        case 'role': return res.json({ revision,role:lookup(roles.find(r => r.id === roleId)) })
        case 'employees':
          return res.json({ revision,self:actor,employees:[...people.values()].map(p => employee(directory,p)) } satisfies StaffEmployees)
        case 'employee': {
          const parsed = employeeLookup.safeParse(req.body)
          if (!parsed.success) throw new AccessError(400,'Expected employee identifier')
          return res.json({ revision,employee:employee(directory,lookup(people.get(parsed.data.openId))) })
        }
      }
    } catch (error) {
      if (!(error instanceof AccessError)) throw error
      return res.status(error.status).json({ code:error.status === 409 ? 'STAFF_ACCESS_CONFLICT' : 'STAFF_ACCESS_ERROR',
        message:error.message,revision:error.revision })
    }
  }
}
