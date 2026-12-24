import type { MedusaResponse, MedusaStoreRequest } from '@medusajs/framework/http'
import { accountDatabase } from '../modules/customer-account/database'
import { AccountError } from '../modules/customer-account/errors'
import type { Connection } from '../modules/customization/store'
import { guestTokenHash, issueGuestSession, listGuestFavorites, mergeGuestFavorites,
  updateGuestFavorite } from '../modules/legacy-content/guest-favorites'
import { database } from '../modules/payment-shared/security'
import { accountInput, AccountInputError, guestFavoriteTokenHeader } from '../shared/contracts'
import { accountError } from './account-http'
import { accountIp, requestLimiter } from './account-rate-limit'

type Operation = 'issue' | 'list' | 'update' | 'merge'

// One atomic Redis check per request. requestLimiter retains bounded per-process
// fixed windows when Redis is down, including the stricter issuance window.
export function guestFavoriteLimits(limit = requestLimiter()) {
  return (ip: string, operation: Operation, hash?: string, productId?: string) => {
    if (operation === 'issue') return limit([['guest-favorite:issue:'+ip,6,600_000]])
    const prefix = 'guest-favorite:'+operation+':'
    return limit([
      [prefix+'ip:'+ip,90],
      [prefix+'token:'+hash,40],
      ...(productId ? [[prefix+'product:'+productId,180] as [string,number]] : []),
    ])
  }
}
const limit = guestFavoriteLimits()

function transaction<T>(run: (tx: Connection)=>Promise<T>) {
  return accountDatabase(database(process.env.DATABASE_URL!)).run(work=>work.transaction(run))
}

export function guestFavoriteEndpoint(operation: Operation) {
  return async (req: MedusaStoreRequest, res: MedusaResponse) => {
    res.setHeader('Cache-Control','private, no-store')
    try {
      // Store middleware verifies the publishable key. Browsers must use a
      // same-origin BFF, which exchanges its HttpOnly cookie for the header.
      const context = req.publishable_key_context
      if (!context?.key || !context.sales_channel_ids?.length) throw new AccountError(403,'SALES_CHANNEL_REQUIRED')
      if (req.headers.origin !== undefined) throw new AccountError(403,'FORBIDDEN')
      const ip = accountIp(req)
      if (operation === 'issue') {
        await limit(ip,operation)
        accountInput.empty(req.body)
        return res.status(201).json(await transaction(issueGuestSession))
      }
      const actor = req.auth_context
      if (operation === 'merge' && (actor?.actor_type !== 'customer' || !actor.actor_id))
        throw new AccountError(401,'AUTH_REQUIRED')
      const hash = guestTokenHash(req.headers[guestFavoriteTokenHeader])
      if (operation === 'update') {
        const input = accountInput.guestFavorite(req.body)
        await limit(ip,operation,hash,input.product_id)
        return res.json(await transaction(tx=>updateGuestFavorite(tx,hash,context.sales_channel_ids,input)))
      }
      await limit(ip,operation,hash)
      if (operation === 'list') return res.json(await transaction(tx=>listGuestFavorites(tx,hash)))
      accountInput.empty(req.body)
      return res.json(await transaction(tx=>mergeGuestFavorites(tx,hash,actor!.actor_id)))
    } catch (error) {
      if (error instanceof AccountInputError) return res.status(400).json({code:'INVALID_INPUT'})
      if (error instanceof AccountError) return accountError(res,error)
      // Database diagnostics may contain sensitive request data.
      return res.status(503).json({code:'FAVORITES_UNAVAILABLE'})
    }
  }
}
