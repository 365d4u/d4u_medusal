import {ModuleProvider,Modules} from '@medusajs/framework/utils'
import CosFileProvider from './service'
export default ModuleProvider(Modules.FILE,{services:[CosFileProvider]})
