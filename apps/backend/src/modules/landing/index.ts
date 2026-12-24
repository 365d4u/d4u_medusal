import { Module } from '@medusajs/framework/utils'
import LandingService from './service'

export default Module('landing', { service: LandingService })
