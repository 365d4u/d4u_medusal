// Both fragments use binding alias b. A restricted account must prove a live
// conversation using its own confirmed local send, never a previous CRM link.
export const authorizedCrmId = `CASE WHEN b.allow_crm_history
  THEN coalesce(b.merged_flow_crm_id,b.flow_crm_id,b.live_chat_crm_id) END`

export const eligibleForCrm = `(CASE WHEN b.allow_crm_history THEN (${authorizedCrmId}) IS NOT NULL
  ELSE EXISTS (SELECT 1 FROM chat_messages proof WHERE proof.medusa_customer_id=b.medusa_customer_id
    AND proof.channel='live_chat' AND proof.is_local AND proof.direction='inbound'
    AND NOT proof.is_history AND NOT proof.is_deleted
    AND proof.delivery_status='delivered' AND proof.crm_message_id IS NOT NULL) END)`
