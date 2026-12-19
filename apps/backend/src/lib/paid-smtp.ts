// Transport settings shared by invoice and custom-order mail.
export function paidSmtpSettings(env: NodeJS.ProcessEnv = process.env) {
  if (!env.PAID_SMTP_HOST || !env.PAID_SMTP_USER || !env.PAID_SMTP_PASSWORD || !env.PAID_SMTP_FROM) return null
  return { from: { name: '365D4U', address: env.PAID_SMTP_FROM }, options: {
    host: env.PAID_SMTP_HOST, port: Number(env.PAID_SMTP_PORT || 465), secure: env.PAID_SMTP_SECURE !== 'false',
    requireTLS: true, auth: { user: env.PAID_SMTP_USER, pass: env.PAID_SMTP_PASSWORD },
    connectionTimeout: 10000, greetingTimeout: 10000, socketTimeout: 20000,
  } }
}
