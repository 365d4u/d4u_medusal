import { logoutCli } from '../../../../../../modules/staff-iam/cli'
import { endpoint } from '../../../../../../modules/staff-iam/http'

export const AUTHENTICATE = false
export const POST = endpoint(logoutCli)
