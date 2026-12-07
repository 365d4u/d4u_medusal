import { ModuleProvider, Modules } from "@medusajs/framework/utils"
import WordPressAuth from "./service"
export default ModuleProvider(Modules.AUTH,{services:[WordPressAuth]})
