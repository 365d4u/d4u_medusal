import { endpoint } from '../../../../lib/customization-http'
import { listRefunds } from '../../../../modules/customization/workbench-queries'

export const GET = endpoint('staff', listRefunds)
