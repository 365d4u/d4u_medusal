import { staffEndpoint } from '../../../../modules/staff-iam/admin'

export const AUTHENTICATE = false
export const GET = staffEndpoint('employees')
export const PUT = staffEndpoint('updateEmployee')
