import { isCustomerLiveChatEligible } from './live-chat-eligibility'
import { readStoreOrders, requireOrderMaster, type StoreOrderRead } from './store-orders'
import { ensureWebsiteCustomerProfile } from './customer-master'
import { hasFormalDecision, optionalCustomerNo } from './customer-root'
import { bestEffort, registration, type RegistrationMethod } from '../../lib/tracking/authoritative'
import { inheritRegistrationAttribution, type TrackingClient } from '../tracking/service'
import { createHmac, randomUUID } from 'node:crypto'
import type { Connection } from '../customization/store'
import type { MedusaContainer } from '@medusajs/framework/types'
import { medusaAccount } from '../../adapters/medusa-account'
import { flowStudioOrders, flowStudioOrderDetail } from '../../adapters/flow-studio-orders'
import { googleChallenge, issueGoogleChallenge } from './google-challenge'
import { verifyGoogleToken } from '../../adapters/google-id-token'
import { accountMailer } from '../../adapters/account-email'
import { sharedPool } from '../../db/pool'
import { accountDatabase, type AccountDatabase, type AccountWork } from './database'
import { AccountError, invalidCode, invalidCredentials, revoked } from './errors'
import { consumeOtp, issueOtp, loginOtpDeliveryTimeoutMs, otpReceipt, setPasswordMailTimeout, type OtpSender } from './otp'
import { credentialState, markPasswordVerified, verifyMailbox } from './credentials'
import { drainAuthMailOutbox, outboxBatchSize, scheduleMailCleanup, scheduleOutboxDrain, sendImmediate } from './outbox'
import { purgeExpiredAccountRecords } from './maintenance'
import { activeFamily, checkAccess, deviceHash, logout, newSession, revokeCustomer, revokeFamily, rotate, scheduleReceiptCleanup, tokenHash, type AccountClaims } from './sessions'
import { chatHistory, chatMedia, type ChatQuery } from '../../adapters/chat-history'
import { noticeLoginEmail, resolveChatNotice } from './live-chat-outbound'
import { guestInfo, guestSession } from './notice-guest'
import { issueChatSession } from './chat-session'
import { chatStep } from '../../adapters/chat-diagnostics'
import { paymentRequests } from './payment-requests'
import { profile, standardOrders } from './queries'
import { productsMode } from './flow-products-config'
import { mirrorDetail, mirrorProducts, mirrorRows, shadowProducts } from './flow-products-read'
import { claimFlowProducts } from './flow-products-write'
import { scheduleFlowRefresh } from './flow-products-refresh'
import { excludeLocalCustomOrders } from './studio-orders'
import { AccountInputError, accountEmail, liveChatOrderRequired, type AccountOtpPurpose, type accountInput, type StudioOrder } from '../../shared/contracts'

type Input<K extends keyof typeof accountInput> = ReturnType<typeof accountInput[K]>
export interface AccountDependencies {
  db: AccountDatabase
  native: ReturnType<typeof medusaAccount>
  secret: string
  mailer(): OtpSender
  google: typeof verifyGoogleToken
  readChats?: typeof chatHistory
  studioOrders?: typeof flowStudioOrders
  studioOrderDetail?: typeof flowStudioOrderDetail
  onRegistered?: (id: string, method: RegistrationMethod, client?: TrackingClient) => Promise<unknown>
}

export function accountService({ db, native, secret, mailer, google, onRegistered,
  readChats = chatHistory, studioOrders = flowStudioOrders, studioOrderDetail = flowStudioOrderDetail }: AccountDependencies) {
  function trackRegistration(id: string, method: RegistrationMethod, anonymousId?: string, client?: TrackingClient) {
    if (!onRegistered) return
    bestEffort(async ()=>{
      if (anonymousId) {
        // Use a separate connection after session issuance. A failed copy must
        // still allow the registration event to use the existing customer source.
        try { await db.run(work=>inheritRegistrationAttribution(work,anonymousId,id)) }
        catch { console.warn('Registration attribution inheritance failed') }
      }
      await onRegistered(id,method,client)
    })
  }
  const drain = (batchSize: number) => drainAuthMailOutbox(db,secret,mailer,native.exists,batchSize)
  const scheduleDrain = () => scheduleOutboxDrain(db,drain)
  async function verify<T>(work: AccountWork,email: string,purpose: AccountOtpPurpose,code: string, beforeConsume: (tx: Connection) => Promise<T>) {
    const accepted = await work.transaction(tx => consumeOtp(tx,secret,email,purpose,code,beforeConsume))
    if (!accepted) throw invalidCode()
    return accepted.value
  }
  async function requestMail(email: string,purpose: AccountOtpPurpose,ip: string,customerId?: string,passwordDeadline?: number) {
    const message = await db.run(async work => {
      const lock = () => work.lock('email:'+email)
      if (purpose === 'login') {
        // The session lock survives this transaction. Start the OTP transaction
        // afterwards so PostgreSQL now() gives the full cooldown and lifetime.
        await work.transaction(async tx => {
          await tx.query("SET LOCAL lock_timeout = '1500ms'")
          await lock()
        })
      } else await lock()
      if (customerId && await native.hasPassword(customerId,email)) throw new AccountError(409,'PASSWORD_ALREADY_SET')
      return work.transaction(tx => issueOtp(tx,secret,email,purpose,ip))
    })
    scheduleMailCleanup(db,message.expiryDelay)
    if (purpose === 'password_reset') void scheduleDrain().catch(() => { /* Maintenance retries persisted work. */ })
    else await sendImmediate(db,mailer,message,passwordDeadline ?? Date.now() + loginOtpDeliveryTimeoutMs())
    return otpReceipt(purpose)
  }
  async function writePassword(work: AccountWork,id: string,email: string,password: string) {
    // Medusa commits separately. Never restore a consumed proof or an old
    // session on an uncertain outcome. A fresh mailbox reset can always retry.
    await native.writePassword(id,email,password)
    // Idempotent after a lost acknowledgement of the ledger update.
    try { await markPasswordVerified(work,id) }
    catch { await markPasswordVerified(work,id) }
  }
  async function owner<T>(id: string, run: (work: AccountWork) => Promise<T>) {
    return db.run(async work => { await work.lock('customer:' + id); return run(work) })
  }
  async function preflightMailbox(work: AccountWork, email: string) {
    const customer = await native.find(email)
    if (customer) {
      await work.lock('customer:' + customer.id)
      await native.assertNoMfa(customer.id)
    }
    return !customer?.has_account
  }
  async function signIn(tx:Connection,id:string,input:{device_label?:string,device_id?:string},verifiedEmail?:string) {
    const no = await optionalCustomerNo(tx,async()=>{
      const owner = await native.get(id)
      const email = owner.email?.trim().toLowerCase()
      // A returning Google subject may have changed mailbox. Never attach the new address.
      if (!email || (verifiedEmail && verifiedEmail!==email)) return null
      return ensureWebsiteCustomerProfile(tx,{email,medusa_customer_id:id,verified:!!verifiedEmail,
        display_name:[owner.first_name,owner.last_name].filter(Boolean).join(' ') || null})
    },true)
    return newSession(tx,native,id,input.device_label,deviceHash(secret,input.device_id),no)
  }
  async function verifiedMailbox(id: string, family: unknown, code: string) {
    const verificationRequired = () => new AccountError(403,code)
    if (typeof family !== 'string' || !family) throw verificationRequired()
    return owner(id, async work => {
      if (!await activeFamily(work,id,family)) throw revoked()
      const customer = await native.get(id)
      const email = accountEmail(customer.email)
      if (!customer.has_account || email.includes('/') || (await native.find(email))?.id !== id)
        throw verificationRequired()
      // Passwordless account sessions come from OTP or verified Google sign-in.
      // Native emailpass registrations alone are not proof of mailbox ownership.
      const passwords = (await native.passwordProviders(id)).filter(p => p.provider === 'customer-emailpass')
      if (passwords.length && ((await credentialState(work,id))?.password_verified_source !== 'account_verified' ||
          passwords.some(p => p.entity_id?.trim().toLowerCase() !== email))) throw verificationRequired()
      const { rows } = await work.query(`SELECT 1 FROM d4u_customer_auth_identity
        WHERE customer_id=$1 AND deleted_at IS NULL AND (NOT email_verified OR email_normalized<>$2) LIMIT 1`, [id,email])
      if (rows.length) throw verificationRequired()
      return email
    })
  }
  // A native Bearer without a storefront family is authenticated by validateAccountAccess.
  // Never use that token, or an unverified mailbox, as proof of historical ownership.
  async function chatMailbox(id:string, family:unknown) {
    if (family===undefined) return null
    if (typeof family!=='string' || !family) throw revoked()
    try { return await verifiedMailbox(id,family,'CHAT_VERIFICATION_REQUIRED') }
    catch (error) {
      if (error instanceof AccountInputError || (error instanceof AccountError &&
        ['CHAT_VERIFICATION_REQUIRED','IDENTITY_CONFLICT'].includes(error.code))) return null
      throw error
    }
  }
  async function readMirror<T>(id: string, family: unknown, load: (work: AccountWork, email: string) => Promise<T>) {
    const email = await verifiedMailbox(id, family, 'STUDIO_EMAIL_VERIFICATION_REQUIRED')
    const {result,legacy} = await db.run(async work => {
      if (typeof family !== 'string' || !await activeFamily(work, id, family)) throw revoked()
      const legacy = !await hasFormalDecision(work,id)
      if (legacy) await claimFlowProducts(work, id, email)
      const result = await load(work, email)
      if (!await activeFamily(work, id, family)) throw revoked()
      return {result,legacy}
    })
    if (legacy) scheduleFlowRefresh(db, id, email)
    return result
  }
  async function readStudio<T extends StudioOrder>(
    id: string, family: unknown, load: (email: string) => Promise<T[]>, shadow: boolean, key?: string
  ) {
    const email = await verifiedMailbox(id, family, 'STUDIO_EMAIL_VERIFICATION_REQUIRED')
    // Release the customer lock and DB connection before waiting for Flow.
    const started = performance.now()
    const studio = await load(email)
    const orders = await db.run(async work => {
      if (typeof family !== 'string' || !await activeFamily(work,id,family)) throw revoked()
      return excludeLocalCustomOrders(work, id, studio)
    })
    if (shadow) shadowProducts(orders, started, () => db.run(async work => {
      if (!key) return mirrorRows(work, id, email)
      const order = await mirrorDetail(work, id, email, key)
      return order ? [order] : []
    }))
    return orders
  }
  return {
    drainAuthMailOutbox: (batchSize = outboxBatchSize) => scheduleOutboxDrain(db,drain,batchSize),
    scheduleOutboxDrain: scheduleDrain,
    purgeExpiredAccountRecords: (options: {now: Date; batchSize: number}) => db.run(work =>
      work.transaction(tx => purgeExpiredAccountRecords(tx,options))),
    resumeExpiryTimers() {
      scheduleReceiptCleanup(db,0)
      scheduleMailCleanup(db,0)
    },
    checkAccess: (claims: AccountClaims, refresh = false) => db.run(work => checkAccess(work,native,claims,refresh)),
    requestOtp(input: Input<'requestOtp'>, ip: string) {
      return requestMail(input.email,input.purpose ?? 'login',ip)
    },
    verifyOtp(input: Input<'verifyOtp'>, client?: TrackingClient) {
      return db.run(async work => {
        await work.lock('email:' + input.email)
        const first = await verify(work,input.email,'login',input.code,() => preflightMailbox(work,input.email))
        const customer = await native.ensure(input.email)
        await work.lock('customer:' + customer.id)
        await verifyMailbox(work,native,customer.id)
        const session = await work.transaction(tx => signIn(tx,customer.id,input,input.email))
        if (first) trackRegistration(customer.id,'email_otp',input.anonymous_id,client)
        return session
      })
    },
    login(input: Input<'login'>) {
      return db.run(async work => {
        await work.lock('email:' + input.email)
        const customer = await native.find(input.email).catch(error => {
          if (error instanceof AccountError && error.code === 'IDENTITY_CONFLICT') return undefined
          throw error
        })
        if (customer) await work.lock('customer:' + customer.id)
        await native.verifyPassword(customer?.id,input.email,input.password)
        if (!customer) throw invalidCredentials()
        return work.transaction(tx => signIn(tx,customer.id,input))
      })
    },
    reset(input: Input<'reset'>) {
      return db.run(async work => {
        const {email,code,new_password} = input
        await work.lock('email:' + email)
        const id = await verify(work,email,'password_reset',code,async tx => {
          // Never resolve an owner before proof. Revocation and OTP consumption
          // commit together, so any preflight or ledger failure is retryable.
          const owner = await native.find(email)
          if (!owner) throw invalidCode()
          await work.lock('customer:' + owner.id)
          await native.assertNoMfa(owner.id)
          const claimed = await native.ensure(email,undefined,owner.id)
          if (claimed.id !== owner.id || !claimed.has_account) throw new AccountError(409,'IDENTITY_CONFLICT')
          await revokeCustomer(tx,owner.id,'password_reset')
          return owner.id
        })
        await writePassword(work,id,email,new_password)
        return work.transaction(tx => signIn(tx,id,input,email))
      })
    },
    googleChallenge: () => db.run(issueGoogleChallenge),
    async google(input: Input<'google'>, client?: TrackingClient) {
      const claims = await google(input.id_token)
      const { subject,email,email_authoritative } = claims
      return db.run(async work => {
        const challenge = await googleChallenge(work,input,claims)
        await work.lock('google:' + subject)
        const { rows } = await work.query(`SELECT customer_id FROM d4u_customer_auth_identity
          WHERE provider='google' AND provider_subject=$1 AND deleted_at IS NULL`, [subject])
        let id: string = rows[0]?.customer_id
        let first = false
        if (!id || challenge?.pending) {
          await work.lock('email:' + email)
          if (!email_authoritative || challenge?.pending) {
            if (!input.code) {
              await challenge?.bindOtp()
              throw new AccountError(409,'GOOGLE_EMAIL_VERIFICATION_REQUIRED')
            }
            first = await verify(work,email,'login',input.code,() => preflightMailbox(work,email))
          } else first = await preflightMailbox(work,email)
          if (!id) id = (await native.ensure(email,claims.name)).id
        }
        await work.lock('customer:' + id)
        if (rows.length) await native.assertNoMfa(id)
        if (!rows.length || (email_authoritative && (await native.get(id)).email?.trim().toLowerCase() === email))
          await verifyMailbox(work,native,id)
        const session = await work.transaction(async tx => {
          await challenge?.consume(tx)
          if (!rows.length) await tx.query(`INSERT INTO d4u_customer_auth_identity(id,customer_id,provider,provider_subject,email_normalized)
            VALUES($1,$2,'google',$3,$4)`, [randomUUID(),id,subject,email])
          return signIn(tx,id,input,email)
        })
        if (!rows.length && first) trackRegistration(id,'google',input.anonymous_id,client)
        return session
      })
    },
    refresh: (input: Input<'refresh'>) => rotate(db,native,secret,input.refresh_token,input.device_id),
    async logout(input: Input<'logout'>, actor?: string, family?: unknown) {
      if (input.current_device && !input.all_devices) {
        if (!actor || typeof family !== 'string') throw new AccountError(401,'AUTH_REQUIRED')
        return owner(actor,async work => {
          if (!await activeFamily(work,actor,family)) throw revoked()
          return { ok: true, revoked_count: await revokeFamily(work,family,'logout') }
        })
      }
      if (input.all_devices && !actor) throw new AccountError(401,'AUTH_REQUIRED')
      return db.run(async work => ({ ok: true, revoked_count: await logout(work,input.refresh_token,input.all_devices ? actor : undefined) }))
    },
    profile: (id: string) => db.run(work => profile(work,native,id)),
    updateProfile: (id: string, input: Input<'profile'>) => owner(id,async work => {
      await native.update(id,input)
      return profile(work,native,id)
    }),
    async passwordOtp(id: string, ip: string) {
      const deadline = Date.now() + setPasswordMailTimeout
      const email = (await native.get(id)).email.trim().toLowerCase()
      return requestMail(email,'set_password',ip,id,deadline)
    },
    async changePassword(id: string, input: Input<'changePassword'>, family?: unknown, limit?: (email: string) => Promise<void>) {
      const customer = await native.get(id)
      const email = customer.email.trim().toLowerCase()
      return db.run(async work => {
        await work.lock('email:' + email)
        await work.lock('customer:' + id)
        let keep: string | undefined
        if (input.keep_current_device === true) {
          if (typeof family !== 'string' || !await activeFamily(work,id,family)) throw revoked()
          keep = family
        } else if (input.keep_current_device === undefined && input.keep_refresh_token) {
          const { rows } = await work.query(`SELECT family_id FROM d4u_customer_refresh_session
            WHERE customer_id=$1 AND token_hash=$2 AND revoked_at IS NULL AND rotated_at IS NULL AND expires_at>now() AND deleted_at IS NULL`,
            [id,tokenHash(input.keep_refresh_token)])
          if (!family || rows[0]?.family_id === family) keep = rows[0]?.family_id
        }
        let count: number
        if (await native.hasPassword(id,email)) {
          if (!input.current_password || input.code) throw invalidCredentials()
          await limit?.(email)
          await native.verifyPassword(id,email,input.current_password)
          // A legacy native registration alone does not prove mailbox ownership.
          if ((await credentialState(work,id))?.password_verified_source !== 'account_verified')
            throw new AccountError(403,'PASSWORD_EMAIL_VERIFICATION_REQUIRED')
          count = await work.transaction(tx => revokeCustomer(tx,id,'password_changed',keep))
        } else {
          if (!input.code || input.current_password) throw invalidCode()
          count = await verify(work,email,'set_password',input.code,async tx => {
            await native.assertNoMfa(id)
            return revokeCustomer(tx,id,'password_changed',keep)
          })
        }
        await writePassword(work,id,email,input.new_password)
        return { ok: true, revoked_count: count }
      })
    },
    addresses: async (id: string) => ({ addresses: await native.addresses(id) }),
    createAddress: (id: string,input: Input<'createAddress'>) => owner(id,async () => ({ address: await native.createAddress(id,input) })),
    updateAddress: (id: string,addressId: string,input: Input<'updateAddress'>) => owner(id,async () => ({ address: await native.updateAddress(id,addressId,input) })),
    deleteAddress: (id: string,addressId: string) => owner(id,async () => { await native.deleteAddress(id,addressId); return { ok: true } }),
    orders: (id: string, input: Input<'orders'>) => db.run(work => standardOrders(work,id,input.limit,input.offset)),
    paymentRequests: (id: string, input: Input<'orders'>) => db.run(work => paymentRequests(work,id,input.limit,input.offset)),
    guestInfo: (token:string,id?:string)=>db.run(work=>guestInfo(work,token,id)),
    guestSession: (token:string,id?:string)=>guestSession(db,token,id),
    chatNotice: (token:string,id?:string)=>db.run(work=>resolveChatNotice(work,token,id)),
    noticeLoginEmail: (token:unknown)=>db.run(work=>noticeLoginEmail(work,token)),
    async chatSession(id:string, family:unknown) {
      const email = await chatMailbox(id,family)
      const customer = await native.get(id)
      if (!await isCustomerLiveChatEligible(db,id,customer.email))
        throw new AccountError(403,liveChatOrderRequired.code)
      const name = [customer.first_name,customer.last_name].filter(Boolean).join(' ').trim().slice(0,200)
      const actor = {id,email,name,loginEmail:customer.email}
      const session = await issueChatSession(db,actor)
      if (await chatMailbox(id,family) !== email)
        return issueChatSession(db,{...actor,email:null,loginEmail:(await native.get(id)).email})
      return session
    },
    async chatMedia(id: string, family: unknown, key: string) {
      chatStep('verify_account')
      if (typeof family !== 'string') throw new AccountError(403,'CHAT_VERIFICATION_REQUIRED')
      const email = await verifiedMailbox(id, family, 'CHAT_VERIFICATION_REQUIRED')
      const media = await chatMedia({ id, email, family, secret, audience:'customer' }, key)
      chatStep('recheck_account')
      if (await verifiedMailbox(id, family, 'CHAT_VERIFICATION_REQUIRED') !== email) throw revoked()
      return {...media,recheck:async () => {
        if (await verifiedMailbox(id, family, 'CHAT_VERIFICATION_REQUIRED') !== email) throw revoked()
        await media.recheck()
      }}
    },
    async chats(id: string, family: unknown, query: ChatQuery) {
      chatStep('verify_account')
      if (typeof family !== 'string') throw new AccountError(403,'CHAT_VERIFICATION_REQUIRED')
      const email = await verifiedMailbox(id, family, 'CHAT_VERIFICATION_REQUIRED')
      const page = await readChats({ id, email, family, secret, audience:'customer' }, query)
      // Do not return a result after a sign-out or a change to the verified mailbox.
      chatStep('recheck_account')
      if (await verifiedMailbox(id, family, 'CHAT_VERIFICATION_REQUIRED') !== email) throw revoked()
      return page
    },
    async unifiedOrders(id:string,family:unknown,input:StoreOrderRead) {
      requireOrderMaster()
      const verify=()=>verifiedMailbox(id,family,'ORDER_ACCESS_DENIED').catch(error=>{
        if (error instanceof AccountError && error.code==='IDENTITY_CONFLICT')
          throw new AccountError(403,'ORDER_ACCESS_DENIED')
        throw error
      })
      const email=await verify()
      const result=await db.run(work=>readStoreOrders(work,id,email,{preview:false},input))
      // A merge, revocation or sign-out during the snapshot invalidates the response.
      if (await verify()!==email) throw revoked()
      return result
    },
    async studioOrders(id: string, family: unknown) {
      const mode = await db.run(work=>hasFormalDecision(work,id,true)) ? 'mirror' : productsMode()
      if (mode === 'mirror')
        return readMirror(id, family, (work, email) => mirrorProducts(work, id, email, ['standard', 'custom']))
      return { orders: await readStudio(id, family, studioOrders, mode === 'shadow') }
    },
    async studioOrder(id: string, family: unknown, orderNo: string) {
      const mode = await db.run(work=>hasFormalDecision(work,id,true)) ? 'mirror' : productsMode()
      const order = mode === 'mirror'
        ? await readMirror(id, family, (work, email) => mirrorDetail(work, id, email, orderNo))
        : (await readStudio(id, family, async email => {
          const detail = await studioOrderDetail(email, orderNo)
          return detail ? [detail] : []
        }, mode === 'shadow', orderNo))[0]
      if (!order) throw new AccountError(404, 'STUDIO_ORDER_NOT_FOUND')
      return { order }
    },
  }
}

export function accounts(scope?: MedusaContainer) {
  const injected = scope?.resolve<AccountDependencies>('accountDependencies', { allowUnregistered: true })
  if (injected) return accountService(injected)
  const jwt =
    scope?.resolve<{ projectConfig?: { http?: { jwtSecret?: string | Buffer } } }>('configModule', {
      allowUnregistered: true,
    })?.projectConfig?.http?.jwtSecret ?? process.env.JWT_SECRET
  if ((typeof jwt !== 'string' || !jwt) && (!Buffer.isBuffer(jwt) || !jwt.length)) {
    throw new AccountError(503, 'IDENTITY_UNAVAILABLE')
  }
  const secret =
    process.env.CUSTOMER_AUTH_OTP_SECRET ||
    createHmac('sha256', jwt).update('d4u-customer-otp-v1').digest('hex')
  const pool = sharedPool()
  return accountService({
    native: medusaAccount(scope),
    db: accountDatabase(pool),
    onRegistered: (id, method, client) => registration(pool, id, method, client),
    secret,
    mailer: accountMailer,
    google: verifyGoogleToken,
  })
}
