import { Module } from '@medusajs/framework/utils'
import StoriesService from './service'

export default Module('stories', { service: StoriesService })
