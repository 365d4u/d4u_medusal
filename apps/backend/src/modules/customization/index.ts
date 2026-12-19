import { Module } from '@medusajs/framework/utils'
import CustomizationService from './service'

export const CUSTOMIZATION_MODULE = 'customization'
export default Module<typeof CUSTOMIZATION_MODULE, typeof CustomizationService, {}>(CUSTOMIZATION_MODULE, { service: CustomizationService })
