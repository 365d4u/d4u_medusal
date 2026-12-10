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
    const transport = nodemailer.createTransport({ ...settings.options,
      connectionTimeout: Math.min(settings.options.connectionTimeout,remaining),
      greetingTimeout: Math.min(settings.options.greetingTimeout,remaining),
      socketTimeout: Math.min(settings.options.socketTimeout,remaining),
      socketCloseTimeout: 0,
    })
    try {
      const action = { login: 'sign in', password_reset: 'reset your password', set_password: 'set your password' }[purpose]
      const result = await transport.sendMail({ signal, from: settings.from, to: { name: '', address: email },
        subject: '365D4U verification code', text: `Use ${code} to ${action}. This code expires in ten minutes.` })
      if (!result.accepted?.length) throw new Error()
    } catch { throw new AccountError(503,'EMAIL_DELIVERY_UNAVAILABLE') }
    finally { transport.close() }
  }
}
