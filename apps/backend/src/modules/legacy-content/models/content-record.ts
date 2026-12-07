import { model } from "@medusajs/framework/utils"

export const ContentRecord = model.define("d4u_content_record", {
  id: model.id().primaryKey(),
  key: model.text().unique(),
  payload: model.json(),
})
