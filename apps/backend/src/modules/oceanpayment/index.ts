import { ModuleProvider, Modules } from "@medusajs/framework/utils"
import OceanPaymentProvider, { OceanApplePayProvider } from "./service"
export default ModuleProvider(Modules.PAYMENT, { services: [OceanPaymentProvider, OceanApplePayProvider] })
