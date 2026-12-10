import { createHmac, randomUUID } from 'node:crypto'
import type { MedusaContainer } from '@medusajs/framework/types'
import { medusaAccount } from '../../adapters/medusa-account'
import { verifyGoogleToken } from '../../adapters/google-id-token'
import { accountMailer } from '../../adapters/account-email'
import { database } from '../payment-shared/security'
import { accountDatabase, type AccountDatabase, type AccountWork } from './database'
import { AccountError, invalidCode, invalidCredentials } from './errors'
import { consumeOtp, issueOtp, otpReceipt, type OtpSender } from './otp'
import { logout, newSession, revokeCustomer, rotate } from './sessions'
import { profile, standardOrders } from './queries'
import type { AccountOtpPurpose, accountInput } from '../../shared/contracts'

type Input<K extends keyof typeof accountInput> = ReturnType<typeof accountInput[K]>
export interface AccountDependencies {
  db: AccountDatabase
  native: ReturnType<typeof medusaAccount>
  secret: string
  mailer(): OtpSender
  google: typeof verifyGoogleToken
}

export function accountService({ db, native, secret, mailer, google }: AccountDependencies) {
  async function verify(work: AccountWork,email: string,purpose: AccountOtpPurpose,code: string) {
    const accepted = await work.transaction(tx => consumeOtp(tx,secret,email,purpose,code))
    if (!accepted) throw invalidCode()
  }
  async function send(work: AccountWork, email: string,purpose: AccountOtpPurpose,ip: string) {
    const deliver = mailer() // Check settings for every address, including unknown reset recipients.
    const code = await work.transaction(async tx => {
      const code = await issueOtp(tx,secret,email,purpose,ip)
      if (purpose !== 'password_reset') await deliver(email,purpose,code)
      return code
    })
    if (purpose === 'password_reset') {
      // Check existence and SMTP delivery off the response path. Unknown addresses
      // have the same receipt, cooldown and transport configuration errors.
      void native.exists(email).then(async exists => { if (exists) await deliver(email,purpose,code) }).catch(() => {
        console.warn('Account reset email delivery unavailable')
      })
    }
    return otpReceipt(purpose)
  }
  async function owner<T>(id: string, run: (work: AccountWork) => Promise<T>) {
    return db.run(async work => { await work.lock('customer:' + id); return run(work) })
  }
  return {
    requestOtp(input: Input<'requestOtp'>, ip: string) {
      return db.run(async work => {
        await work.lock('email:' + input.email)
        return send(work,input.email,input.purpose ?? 'login',ip)
      })
    },
    verifyOtp(input: Input<'verifyOtp'>) {
      return db.run(async work => {
        await work.lock('email:' + input.email)
        await verify(work,input.email,'login',input.code)
        const customer = await native.ensure(input.email,input)
        await work.lock('customer:' + customer.id)
        return work.transaction(tx => newSession(tx,native,customer.id,input.device_label))
      })
    },
    login(input: Input<'login'>) {
      return db.run(async work => {
        await work.lock('email:' + input.email)
        const { customer,migrated } = await native.verifyPassword(input.email,input.password)
        await work.lock('customer:' + customer.id)
        if (migrated) await native.writePassword(customer.id,input.email,input.password)
        const response = await work.transaction(tx => newSession(tx,native,customer.id,input.device_label))
        return migrated ? { ...response, migrated_legacy_password: true } : response
      })
    },
    reset(input: Input<'reset'>) {
      return db.run(async work => {
        await work.lock('email:' + input.email)
        await verify(work,input.email,'password_reset',input.code)
        if (!await native.exists(input.email)) throw invalidCode()
        const customer = await native.ensure(input.email)
        await work.lock('customer:' + customer.id)
        await revokeCustomer(work,customer.id,'password_reset')
        await native.writePassword(customer.id,input.email,input.new_password)
        return work.transaction(tx => newSession(tx,native,customer.id,input.device_label))
      })
    },
    async google(input: Input<'google'>) {
      const { subject,email } = await google(input.id_token)
      return db.run(async work => {
        await work.lock('google:' + subject)
        const { rows } = await work.query(`SELECT customer_id FROM d4u_customer_auth_identity
          WHERE provider='google' AND provider_subject=$1 AND deleted_at IS NULL`, [subject])
        let id: string = rows[0]?.customer_id
        if (!id) {
          await work.lock('email:' + email)
          id = (await native.ensure(email)).id
        }
        await work.lock('customer:' + id)
        return work.transaction(async tx => {
          if (!rows.length) await tx.query(`INSERT INTO d4u_customer_auth_identity(id,customer_id,provider,provider_subject,email_normalized)
            VALUES($1,$2,'google',$3,$4)`, [randomUUID(),id,subject,email])
          return newSession(tx,native,id,input.device_label)
        })
      })
    },
    refresh: (input: Input<'refresh'>) => db.run(work => rotate(work,native,input.refresh_token)),
    logout(input: Input<'logout'>, actor?: string) {
      if (input.all_devices && !actor) throw new AccountError(401,'AUTH_REQUIRED')
      return db.run(async work => ({ ok: true, revoked_count: await logout(work,input.refresh_token,input.all_devices ? actor : undefined) }))
    },
    profile: (id: string) => db.run(work => profile(work,native,id)),
    updateProfile: (id: string, input: Input<'profile'>) => owner(id,async work => {
      await native.update(id,input)
      return profile(work,native,id)
    }),
    async passwordOtp(id: string, ip: string) {
      const email = (await native.get(id)).email.toLowerCase()
      return db.run(async work => {
        await work.lock('email:' + email)
        if (await native.hasPassword(id)) throw new AccountError(409,'PASSWORD_ALREADY_SET')
        return send(work,email,'set_password',ip)
      })
    },
    async changePassword(id: string, input: Input<'changePassword'>) {
      const email = (await native.get(id)).email.toLowerCase()
      return db.run(async work => {
        await work.lock('email:' + email)
        await work.lock('customer:' + id)
        if (await native.hasPassword(id)) {
          if (!input.current_password || input.code) throw invalidCredentials()
          if ((await native.verifyPassword(email,input.current_password)).customer.id !== id) throw invalidCredentials()
        } else {
          if (!input.code || input.current_password) throw invalidCode()
          await verify(work,email,'set_password',input.code)
        }
        const count = await revokeCustomer(work,id,'password_changed',input.keep_refresh_token)
        await native.writePassword(id,email,input.new_password)
        return { ok: true, revoked_count: count }
      })
    },
    addresses: async (id: string) => ({ addresses: await native.addresses(id) }),
    createAddress: (id: string,input: Input<'createAddress'>) => owner(id,async () => ({ address: await native.createAddress(id,input) })),
    updateAddress: (id: string,addressId: string,input: Input<'updateAddress'>) => owner(id,async () => ({ address: await native.updateAddress(id,addressId,input) })),
    deleteAddress: (id: string,addressId: string) => owner(id,async () => { await native.deleteAddress(id,addressId); return { ok: true } }),
    orders: (id: string, input: Input<'orders'>) => db.run(work => standardOrders(work,id,input.limit,input.offset)),
  }
}

export function accounts(scope: MedusaContainer) {
  const injected = scope.resolve<AccountDependencies>('accountDependencies',{ allowUnregistered: true })
  if (injected) return accountService(injected)
  const jwt = scope.resolve('configModule').projectConfig.http.jwtSecret
  if (typeof jwt !== 'string' && !Buffer.isBuffer(jwt)) throw new AccountError(503,'IDENTITY_UNAVAILABLE')
  const secret = process.env.CUSTOMER_AUTH_OTP_SECRET || createHmac('sha256',jwt).update('d4u-customer-otp-v1').digest('hex')
  return accountService({ native: medusaAccount(scope),db: accountDatabase(database(process.env.DATABASE_URL!)),
    secret, mailer: accountMailer, google: verifyGoogleToken })
}
