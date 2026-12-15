import { Module } from '@medusajs/framework/utils'
import TrackingService from './service'

// Tracking records are private to this module. Do not expose generic graph links.
export default Module('tracking', { service: TrackingService })
