import { staffEndpoint } from '../../../../modules/staff-iam/admin'

export const AUTHENTICATE = false
export const GET = staffEndpoint('roles')
export const POST = staffEndpoint('createRole')
