import { endpoint } from '../../../../lib/customization-http'
import { listRefunds } from '../../../../modules/customization/workbench-queries'

export const AUTHENTICATE = false

export const GET = endpoint('staff', listRefunds)
