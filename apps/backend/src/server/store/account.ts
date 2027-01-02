import { createHash } from 'node:crypto'
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify'
import { traceChat } from '../../adapters/chat-diagnostics'
import { parseChatMediaKey, parseChatQuery } from '../../adapters/chat-history'
import { streamChatMedia } from '../../adapters/chat-media'
import { accountActor, accountEndpoint, limitAccountIp, limitPassword } from '../../lib/account-http'
import { accountIp, requestLimiter } from '../../lib/account-rate-limit'
import { trackingClient } from '../../lib/tracking/client'
import { accounts } from '../../modules/customer-account/account'
import { AccountError, revoked } from '../../modules/customer-account/errors'
import { accountAddressId, accountInput } from '../../shared/contracts'
import { studioOrderNumber } from '../../shared/contracts/studio-order'
import { conditionalLogoutCustomerAuth, optionalCustomerBearer, requireCustomerBearer } from '../core/customer-auth'
import { createExpressResponse, runExpressHandler } from '../core/express-bridge'

const limitNotice = requestLimiter()

export async function privateAccountHeaders(_request: FastifyRequest, reply: FastifyReply) {
  reply.header('cache-control', 'private, no-store, max-age=0')
  reply.header('pragma', 'no-cache')
}

function endpoint(run: Parameters<typeof accountEndpoint>[0]) {
  const handler = accountEndpoint(run)
  return (request: FastifyRequest, reply: FastifyReply) => runExpressHandler(handler, request, reply)
}

function family(meta?: Record<string, unknown>) {
  return meta?.d4u_account_access === true ? meta.d4u_family_id : undefined
}

async function chatMedia(request: FastifyRequest, reply: FastifyReply) {
  const res = createExpressResponse(reply)
  try {
    await traceChat(request.headers, 'media', async () => {
      const actor = request.auth_context!
      const key = parseChatMediaKey(request.query as Record<string, unknown>)
      const file = await accounts().chatMedia(actor.actor_id, family(actor.app_metadata), key)
      await streamChatMedia(file, request.headers.range, res.rawStreamTarget(), fetch, async () => {
        // Keep JSON errors possible until the first chunk and final ownership check both succeed.
        await file.recheck()
        res.hijackForRawStream()
      })
    })
  } catch (err) {
    if (res.headersSent || res.destroyed) return void res.destroy()
    const error = err instanceof AccountError ? err : new AccountError(503, 'MEDIA_UNAVAILABLE')
    return reply.code(error.status).send({ code: error.code })
  }
}

export async function registerAccountRoutes(app: FastifyInstance) {
  app.addHook('onRequest', privateAccountHeaders)
  app.setErrorHandler((error, _request, reply) => {
    const status = (error as { statusCode?: number }).statusCode
    if (status === 400 || status === 413 || status === 415) {
      return reply.code(status).send({ code: 'INVALID_INPUT' })
    }
    throw error
  })

  const json = { bodyLimit: 24 * 1024 }
  const member = { ...json, preHandler: requireCustomerBearer }
  const optional = { ...json, preHandler: optionalCustomerBearer }

  app.get('/store/account/profile', member, endpoint((s, r) => s.profile(accountActor(r))))
  app.patch('/store/account/profile', member, endpoint((s, r) =>
    s.updateProfile(accountActor(r), accountInput.profile(r.body))))
  app.post('/store/account/password', member, endpoint((s, r) =>
    s.changePassword(accountActor(r), accountInput.changePassword(r.body),
      family(r.auth_context.app_metadata), email => limitPassword(r, email))))
  app.post('/store/account/password/otp', member, endpoint(async (s, r) => {
    accountInput.empty(r.body ?? {})
    return s.passwordOtp(accountActor(r), await limitAccountIp(r, 'request'))
  }))

  app.get('/store/account/addresses', member, endpoint((s, r) => s.addresses(accountActor(r))))
  app.post('/store/account/addresses', member, endpoint((s, r) =>
    s.createAddress(accountActor(r), accountInput.createAddress(r.body))))
  app.patch('/store/account/addresses/:addressId', member, endpoint((s, r) =>
    s.updateAddress(accountActor(r), accountAddressId(r.params.addressId), accountInput.updateAddress(r.body))))
  app.delete('/store/account/addresses/:addressId', member, endpoint((s, r) =>
    s.deleteAddress(accountActor(r), accountAddressId(r.params.addressId))))

  app.post('/store/account/auth/otp/request', json, endpoint(async (s, r) =>
    s.requestOtp(accountInput.requestOtp(r.body), await limitAccountIp(r, 'request'))))
  app.post('/store/account/auth/otp/verify', json, endpoint(async (s, r) => {
    await limitAccountIp(r, 'verify')
    return s.verifyOtp(accountInput.verifyOtp(r.body), trackingClient(r))
  }))
  app.post('/store/account/auth/password/login', json, endpoint(async (s, r) => {
    const input = accountInput.login(r.body)
    await limitPassword(r, input.email)
    return s.login(input)
  }))
  app.post('/store/account/auth/password/reset', json, endpoint(async (s, r) => {
    await limitAccountIp(r, 'reset')
    return s.reset(accountInput.reset(r.body))
  }))
  app.post('/store/account/auth/google/challenge', json, endpoint(async (s, r) => {
    await limitAccountIp(r, 'google-challenge')
    accountInput.googleChallenge(r.body ?? {})
    return s.googleChallenge()
  }))
  app.post('/store/account/auth/google', json, endpoint(async (s, r) => {
    await limitAccountIp(r, 'google')
    return s.google(accountInput.google(r.body), trackingClient(r))
  }))
  app.post('/store/account/auth/refresh', json, endpoint((s, r) => s.refresh(accountInput.refresh(r.body))))
  app.post('/store/account/auth/logout', { ...json, preHandler: conditionalLogoutCustomerAuth }, endpoint((s, r) => {
    const input = accountInput.logout(r.body)
    return s.logout(input, input.all_devices || input.current_device ? accountActor(r) : undefined,
      family(r.auth_context?.app_metadata))
  }))

  app.get('/store/account/orders', member, endpoint((s, r) => s.orders(accountActor(r), accountInput.orders(r.query))))
  app.get('/store/account/orders/payment-requests', member, endpoint((s, r) =>
    s.paymentRequests(accountActor(r), accountInput.orders(r.query))))
  app.get('/store/account/orders/unified', member, endpoint((s, r) =>
    s.unifiedOrders(accountActor(r), family(r.auth_context.app_metadata), { query: r.query })))
  app.get('/store/account/orders/unified/:id', member, endpoint((s, r) =>
    s.unifiedOrders(accountActor(r), family(r.auth_context.app_metadata), { query: r.query, id: r.params.id })))

  const list = endpoint((s, r) => {
    if (Object.keys(r.query).length) throw new AccountError(400, 'INVALID_INPUT')
    return s.studioOrders(accountActor(r), family(r.auth_context.app_metadata))
  })
  const detail = endpoint((s, r) => {
    const number = r.params.orderNo ?? r.query.order_no
    if (Object.keys(r.query).length !== (r.params.orderNo ? 0 : 1) ||
        typeof number !== 'string' || !studioOrderNumber.test(number)) throw new AccountError(400, 'INVALID_INPUT')
    return s.studioOrder(accountActor(r), family(r.auth_context.app_metadata), number)
  })
  app.get('/store/account/orders/studio', member, list)
  app.get('/store/account/orders/studio/detail', member, detail)
  app.get('/store/account/studio-orders/:orderNo', member, detail)
  app.get('/store/account/products', member, list)
  app.get('/store/account/products/detail', member, detail)
  app.get('/store/account/products/:orderNo', member, detail)

  app.get('/store/account/chat-history', member, endpoint((s, r) =>
    traceChat(r.headers, r.query.earlier ? 'earlier' : r.query.thread ? 'thread' : 'list', () =>
      s.chats(accountActor(r), family(r.auth_context.app_metadata), parseChatQuery(r.query)))))
  app.get('/store/account/chat-history/media', member, chatMedia)
  const session = endpoint((s, r) => {
    const meta = r.auth_context.app_metadata
    if (meta?.d4u_account_access === true ? !meta.d4u_family_id : !r.auth_context.auth_identity_id) throw revoked()
    return s.chatSession(accountActor(r), family(meta))
  })
  app.post('/store/account/chat-session', member, async (request, reply) => {
    reply.header('cache-control', 'private, no-store')
    await session(request, reply)
  })

  app.get('/store/account/chat-notice/:token', optional, endpoint((s, r) => {
    const actor = r.auth_context?.actor_id
    return r.query.guest === '1' ? s.guestInfo(r.params.token, actor) : s.chatNotice(r.params.token, actor)
  }))
  app.post('/store/account/chat-notice/:token/guest-session', optional, endpoint(async (s, r) => {
    if (!r.is('application/json') || !r.body || typeof r.body !== 'object' ||
        Array.isArray(r.body) || Object.keys(r.body).length) throw new AccountError(400, 'INVALID_INPUT')
    const id = createHash('sha256').update(r.params.token).digest('hex')
    await limitNotice([['notice-ip:' + accountIp(r), 60], ['notice-link:' + id, 12]])
    return s.guestSession(r.params.token, r.auth_context?.actor_id)
  }))
  app.post('/store/account/chat-notice/otp/request', json, endpoint(async (s, r) => {
    const ip = await limitAccountIp(r, 'request')
    const email = await s.noticeLoginEmail((r.body as { token?: unknown })?.token)
    return s.requestOtp(accountInput.requestOtp({ email, purpose: 'login' }), ip)
  }))
  app.post('/store/account/chat-notice/otp/verify', json, endpoint(async (s, r) => {
    await limitAccountIp(r, 'verify')
    const body = r.body as { token?: unknown; code?: unknown; device_id?: unknown }
    const email = await s.noticeLoginEmail(body?.token)
    return s.verifyOtp(accountInput.verifyOtp({ email, code: body.code,
      ...(body.device_id === undefined ? {} : { device_id: body.device_id }) }), trackingClient(r))
  }))
}
