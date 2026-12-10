import { paidSmtpSettings } from '../lib/paid-smtp'
import { AccountError } from '../modules/customer-account/errors'
import type { OtpSender } from '../modules/customer-account/otp'
import nodemailer from 'nodemailer'

export function accountMailer(): OtpSender {
  const settings = paidSmtpSettings()
  if (!settings) throw new AccountError(503,'EMAIL_DELIVERY_UNAVAILABLE')
  return async (email, purpose, code, signal) => {
    const transport = nodemailer.createTransport(settings.options)
    const close = () => transport.close()
    signal?.addEventListener('abort',close,{ once: true })
    try {
      signal?.throwIfAborted()
      const action = { login: 'sign in', password_reset: 'reset your password', set_password: 'set your password' }[purpose]
      const result = await transport.sendMail({ from: settings.from, to: { name: '', address: email },
        subject: '365D4U verification code', text: `Use ${code} to ${action}. This code expires in ten minutes.` })
      if (!result.accepted?.length) throw new Error()
    } catch { throw new AccountError(503,'EMAIL_DELIVERY_UNAVAILABLE') }
    finally { signal?.removeEventListener('abort',close); transport.close() }
  }
}
