import { model } from '@medusajs/framework/utils'

export const SmsConsentSubmission = model.define('d4u_sms_consent_submission', {
  id: model.id({ prefix: 'smsconsent' }).primaryKey(),
  first_name: model.text(),
  last_name: model.text(),
  phone: model.text().nullable(),
  phone_normalized: model.text().nullable(),
  email: model.text().nullable(),
  sms_consent: model.boolean().default(false),
  marketing_sms_consent: model.boolean().nullable(),
  terms_accepted: model.boolean(),
  consent_copy_version: model.text(),
  consent_copy: model.text(),
  source_url: model.text().nullable(),
  ip_address: model.text().nullable(),
  user_agent: model.text().nullable(),
}).checks([
  { name: 'chk_sms_consent_ip_length', expression: 'char_length(ip_address) <= 64' },
  { name: 'chk_sms_consent_agent_length', expression: 'char_length(user_agent) <= 512' },
]).indexes([
  { name: 'idx_sms_consent_phone_normalized', on: ['phone_normalized'] },
  { name: 'idx_sms_consent_created_at', on: ['created_at'] },
])
