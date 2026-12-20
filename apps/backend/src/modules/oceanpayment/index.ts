import { ModuleProvider, Modules } from "@medusajs/framework/utils"
import OceanPaymentProvider, { OceanApplePayProvider, OceanKlarnaProvider, OceanAfterpayProvider } from "./service"
export default ModuleProvider(Modules.PAYMENT, { services: [OceanPaymentProvider, OceanApplePayProvider, OceanKlarnaProvider, OceanAfterpayProvider] })
