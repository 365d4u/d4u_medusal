'use strict'

function readinessUrl(publishUrl, queue) {
  const target = new URL(publishUrl)
  if (!['order_paid','order_paid_test'].includes(queue)) throw new Error('Unexpected queue')
  const path = queue === 'order_paid' ? '/v1/order-paid' : '/v1/order-paid-test'
  const origin = queue === 'order_paid' ? 'https://www.365d4u.com' : 'https://medusa.365d4u.com'
  if (target.href !== origin+path) throw new Error('Paid queue endpoint mismatch')
  return new URL(path+'/readiness',target)
}

async function checkPaidQueue(env, queue, request = fetch) {
  const target = readinessUrl(env.PAID_RABBIT_PUBLISH_URL, queue)
  if (!env.PAID_RABBIT_USER || !env.PAID_RABBIT_PASSWORD) throw new Error('Missing payment publisher identity')
  const authorization = Buffer.from(env.PAID_RABBIT_USER + ':' + env.PAID_RABBIT_PASSWORD).toString('base64')
  const response = await request(target, { method: 'GET', redirect:'error', headers:{Authorization:'Basic '+authorization},
    signal: AbortSignal.timeout(20000) })
  if (!response.ok) throw new Error('Paid queue readiness HTTP ' + response.status)
  const result = await response.json()
  if (result.name !== queue || result.ready !== true) {
    throw new Error('Paid queue identity or readiness mismatch')
  }
}

module.exports = {checkPaidQueue, readinessUrl}
