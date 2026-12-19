import { renderAccountEmail } from '../lib/account-email-template'
import { paidSmtpSettings } from '../lib/paid-smtp'
import { AccountError } from '../modules/customer-account/errors'
import type { OtpSender } from '../modules/customer-account/otp'
import nodemailer from 'nodemailer'

export function accountMailer(): OtpSender {
  const settings = paidSmtpSettings()
  if (!settings) throw new AccountError(503,'EMAIL_DELIVERY_UNAVAILABLE')
  return async (email, purpose, code, signal, deadline) => {
    const remaining = deadline - Date.now()
    if (remaining <= 0 || signal.aborted) throw new AccountError(503,'EMAIL_DELIVERY_UNAVAILABLE')
    let transport: ReturnType<typeof nodemailer.createTransport> | undefined
    try {
      const message = renderAccountEmail(purpose, code)
      transport = nodemailer.createTransport({ ...settings.options,
        connectionTimeout: Math.min(settings.options.connectionTimeout,remaining),
        greetingTimeout: Math.min(settings.options.greetingTimeout,remaining),
        socketTimeout: Math.min(settings.options.socketTimeout,remaining),
        socketCloseTimeout: 0,
      })
      const result = await transport.sendMail({ ...message, signal, from: settings.from, to: { name: '', address: email } })
      if (!result.accepted?.length) throw new Error()
    } catch { throw new AccountError(503,'EMAIL_DELIVERY_UNAVAILABLE') }
    finally { transport?.close() }
  }
}
