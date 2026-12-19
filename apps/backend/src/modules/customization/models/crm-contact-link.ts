import { model } from '@medusajs/framework/utils'

export default model.define('d4u_crm_contact_link', {
  id: model.id().primaryKey(),
  crm_contact_id: model.text(),
  customer_id: model.text(),
  crm_channel: model.text().nullable(),
  last_conversation_id: model.text().nullable(),
}).indexes([
  { name: 'idx_crm_contact_live', on: ['crm_contact_id'], unique: true },
  { name: 'idx_crm_contact_customer', on: ['customer_id'] },
])
