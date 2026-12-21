import { Module } from '@medusajs/framework/utils'
import SmsConsentService from './service'

export const SMS_CONSENT_MODULE = 'smsConsent'
export default Module(SMS_CONSENT_MODULE, { service: SmsConsentService })
