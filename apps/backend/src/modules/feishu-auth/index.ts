import { ModuleProvider, Modules } from '@medusajs/framework/utils'
import FeishuAuth from './service'
export default ModuleProvider(Modules.AUTH,{services:[FeishuAuth]})
