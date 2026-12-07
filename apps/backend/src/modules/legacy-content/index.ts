import { Module } from "@medusajs/framework/utils"
import LegacyContentService from "./service"
export const LEGACY_CONTENT = "legacyContent"
export default Module(LEGACY_CONTENT, { service: LegacyContentService })
