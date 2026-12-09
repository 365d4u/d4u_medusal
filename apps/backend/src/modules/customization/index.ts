import { Module } from '@medusajs/framework/utils'
import CustomizationService from './service'

export default Module<'customization', typeof CustomizationService, {}>('customization', { service: CustomizationService })
