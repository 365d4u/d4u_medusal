import type { FastifyInstance } from 'fastify'
import { flowTransitionCapabilities } from '../../lib/flow-transition-guards'
import {
  STAFF_PAGES,
  automaticFeishuAccess,
  currentStaffGrant,
} from '../../lib/staff-access'
import { staffEndpoint } from '../../modules/staff-iam/admin'
import { staffIam } from '../../modules/staff-iam/http'
import { getExpressRequest, runExpressHandler } from '../core/express-bridge'

const directoryHandler = staffEndpoint('directory')
const syncHandler = staffEndpoint('sync')
const employeesHandler = staffEndpoint('employees')
const updateEmployeeHandler = staffEndpoint('updateEmployee')
const employeeDetailHandler = staffEndpoint('employee')
const revokeEmployeeHandler = staffEndpoint('revoke')
const previewHandler = staffEndpoint('preview')
const rolesHandler = staffEndpoint('roles')
const createRoleHandler = staffEndpoint('createRole')
const roleDetailHandler = staffEndpoint('role')
const updateRoleHandler = staffEndpoint('updateRole')
const deleteRoleHandler = staffEndpoint('deleteRole')

export async function registerAdminStaffAccessRoutes(app: FastifyInstance): Promise<void> {
  app.get('/admin/staff-access', async (request, reply) => {
    await runExpressHandler(employeesHandler, request, reply)
  })

  app.get('/admin/staff-access/me', async (request, reply) => {
    const expressReq = getExpressRequest(request)
    const actorId = expressReq.auth_context?.actor_id
    const grant = expressReq.staff_grant ?? (actorId ? await currentStaffGrant(actorId) : null)
    const iam = staffIam(expressReq)
    reply.header('cache-control', 'private, no-store')
    return reply.send({
      grant,
      transition_capabilities: flowTransitionCapabilities(),
      auth_provider: expressReq.auth_context?.auth_provider ?? null,
      iam_profile: iam?.profile ?? null,
      applications: iam?.applications,
      automatic: automaticFeishuAccess(),
      pages: STAFF_PAGES.map(({ id, label, paths }) => ({ id, label, paths })),
    })
  })

  app.get('/admin/staff-access/directory', async (request, reply) => {
    await runExpressHandler(directoryHandler, request, reply)
  })

  app.post('/admin/staff-access/directory/sync', async (request, reply) => {
    await runExpressHandler(syncHandler, request, reply)
  })

  app.get('/admin/staff-access/employees', async (request, reply) => {
    await runExpressHandler(employeesHandler, request, reply)
  })

  app.put('/admin/staff-access/employees', async (request, reply) => {
    await runExpressHandler(updateEmployeeHandler, request, reply)
  })

  app.post('/admin/staff-access/employees/detail', async (request, reply) => {
    await runExpressHandler(employeeDetailHandler, request, reply)
  })

  app.post('/admin/staff-access/employees/revoke', async (request, reply) => {
    await runExpressHandler(revokeEmployeeHandler, request, reply)
  })

  app.post('/admin/staff-access/preview', async (request, reply) => {
    await runExpressHandler(previewHandler, request, reply)
  })

  app.get('/admin/staff-access/roles', async (request, reply) => {
    await runExpressHandler(rolesHandler, request, reply)
  })

  app.post('/admin/staff-access/roles', async (request, reply) => {
    await runExpressHandler(createRoleHandler, request, reply)
  })

  app.get('/admin/staff-access/roles/:roleId', async (request, reply) => {
    await runExpressHandler(roleDetailHandler, request, reply)
  })

  app.put('/admin/staff-access/roles/:roleId', async (request, reply) => {
    await runExpressHandler(updateRoleHandler, request, reply)
  })

  app.delete('/admin/staff-access/roles/:roleId', async (request, reply) => {
    await runExpressHandler(deleteRoleHandler, request, reply)
  })
}
