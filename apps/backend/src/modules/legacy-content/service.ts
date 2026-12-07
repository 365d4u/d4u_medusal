import { MedusaService } from "@medusajs/framework/utils"
import { ContentRecord } from "./models/content-record"

export default class LegacyContentService extends MedusaService({ ContentRecord }) {}
