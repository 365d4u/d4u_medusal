import { staffEndpoint } from '../../../../../modules/staff-iam/admin'

export const AUTHENTICATE = false
export const GET = staffEndpoint('role')
export const PUT = staffEndpoint('updateRole')
export const DELETE = staffEndpoint('deleteRole')
