import type { FastifyReply, FastifyRequest } from 'fastify'
import { verifyCustomerBearerToken, type CustomerBearerClaims } from '../../lib/auth/jwt'
import { storeReviewScope } from '../../lib/feedback-access'
import { accounts } from '../../modules/customer-account/account'
import { AccountError } from '../../modules/customer-account/errors'
import { getExpressRequest } from './express-bridge'

declare module 'fastify' {
  interface FastifyRequest {
    auth_context?: CustomerBearerClaims
  }
}

export async function requireCustomerBearer(request: FastifyRequest, reply: FastifyReply) {
  // Check MFA separately to preserve the specific challenge response after signature verification.
  const claims = verifyCustomerBearerToken(request.headers.authorization, process.env.JWT_SECRET ?? '', {
    requireMfa: false,
  })
  if (!claims) return reply.code(401).send({ message: 'Unauthorized' })
  if (claims.mfa_enabled && !claims.mfa_challenge_completed_at) {
    return reply.code(401).send({ message: 'MFA verification is required to complete this request' })
  }
  try {
    await accounts().checkAccess(claims)
  } catch (error) {
    if (error instanceof AccountError) return reply.code(error.status).send({ code: error.code })
    throw error
  }
  request.auth_context = claims
  getExpressRequest(request).auth_context = claims
}

export async function optionalCustomerBearer(request: FastifyRequest, reply: FastifyReply) {
  if (request.headers.authorization !== undefined) return requireCustomerBearer(request, reply)
}

export async function reviewCustomerAuth(request: FastifyRequest, reply: FastifyReply) {
  if (request.headers.authorization === undefined && storeReviewScope(request.body)) return
  return requireCustomerBearer(request, reply)
}

export async function conditionalLogoutCustomerAuth(request: FastifyRequest, reply: FastifyReply) {
  const body = request.body as { all_devices?: unknown; current_device?: unknown } | undefined
  if (body?.all_devices === true || body?.current_device === true) return requireCustomerBearer(request, reply)
}
