import { emailLocalPart } from '../modules/customer-account/customer-name'
import { createHash, randomUUID } from 'node:crypto'
import { generateJwtToken, Modules } from '@medusajs/framework/utils'
import type { IAuthModuleService, ICustomerModuleService, MedusaContainer } from '@medusajs/framework/types'
import { createCustomerAddressesWorkflow, updateCustomerAddressesWorkflow } from '@medusajs/medusa/core-flows'
import { AmbiguousCustomerEmail, customerByEmail, resolveOrEnsureCustomer } from './medusa-customization-acl'
import { AccountError, invalidCredentials } from '../modules/customer-account/errors'
import { accountAddressDedupKey, accountInput, type AccountAddress } from '../shared/contracts'

const native = 'customer-emailpass'
export const accessSeconds = 900

export function medusaAccount(scope: MedusaContainer) {
  const auth = scope.resolve<IAuthModuleService>(Modules.AUTH)
  const customers = scope.resolve<ICustomerModuleService>(Modules.CUSTOMER)
  const identities = (id: string) => auth.listAuthIdentities({ app_metadata: { customer_id: id } }, { relations: ['provider_identities'], take: null })
  async function bound(id: string) {
    const rows = await identities(id)
    if (rows.some(i => i.app_metadata?.customer_id !== id)) throw new AccountError(503,'IDENTITY_UNAVAILABLE')
    return rows
  }
  async function passwordProviders(id: string) {
    return (await bound(id)).flatMap(i => i.provider_identities ?? [])
  }
  async function assertNoMfa(id: string, rows?: Awaited<ReturnType<typeof bound>>) {
    for (const identity of rows ?? await bound(id)) {
      if ((await auth.listAuthMfa({ auth_identity_id: identity.id, status: 'enabled' }, { take: 1 })).length)
        throw new AccountError(403, 'MFA_REQUIRED')
    }
  }
  async function jwt(id: string, session: { d4u_session_id: string; d4u_family_id: string; d4u_session_version: number }) {
    const rows = await bound(id)
    await assertNoMfa(id,rows)
    const identity = rows.find(i => i.provider_identities?.some(p => p.provider === native)) ??
      rows[0] ?? await auth.createAuthIdentities({ app_metadata: { customer_id: id } })
    const http = scope.resolve('configModule').projectConfig.http
    // Only the account refresh endpoint can extend these tokens. Medusa's
    // generic token exchange requires an auth_provider claim.
    return generateJwtToken({ actor_id: id, actor_type: 'customer', auth_identity_id: identity.id,
      app_metadata: { customer_id: id, ...session, d4u_account_access: true }, user_metadata: {}, d4u_account_access: true, jti: randomUUID() },
    { secret: http.jwtSecret, jwtOptions: http.jwtOptions, expiresIn: accessSeconds })
  }
  async function hasPassword(id: string, email: string) {
    return (await passwordProviders(id)).some(p => {
      const hash = p.provider_metadata?.password
      if (p.provider !== native || p.entity_id !== email.trim().toLowerCase() || typeof hash !== 'string') return false
      // scrypt-kdf stores a 96-byte envelope with a SHA-256 header checksum.
      // Empty or malformed provider rows must not force a current-password prompt.
      if (hash.length !== 128) return false
      const kdf = Buffer.from(hash,'base64')
      return kdf.length === 96 && kdf.subarray(0,7).equals(Buffer.from('scrypt\0')) &&
        createHash('sha256').update(kdf.subarray(0,48)).digest().subarray(0,16).equals(kdf.subarray(48,64))
    })
  }
  async function verifyPassword(id: string | undefined, email: string, password: string) {
    // Medusa emailpass runs its configured scrypt dummy verification for both a
    // missing identity and a missing password. Never skip it or try another provider.
    const result = await auth.authenticate(native,{ body: { email, password } })
    if (!id || !result.success || result.authIdentity?.app_metadata?.customer_id !== id ||
        result.mfaChallenge || result.location) throw invalidCredentials()
  }
  async function writePassword(id: string, email: string, password: string) {
    const rows = await bound(id)
    const linked = rows.flatMap(i => i.provider_identities ?? [])
    const [existing] = await auth.listProviderIdentities({ entity_id: email, provider: native })
    const alreadyBound = existing && linked.some(p => p.id === existing.id)
    if (existing && !alreadyBound) {
      const other = await auth.retrieveAuthIdentity(existing.auth_identity_id!)
      if (Object.keys(other.app_metadata ?? {}).length) throw new AccountError(409,'IDENTITY_CONFLICT')
      // An unfinished native signup must never install its existing password on a verified customer.
      await auth.deleteProviderIdentities([existing.id])
    }
    if (!alreadyBound) {
      // Reusing an identity after takeover would make its late-issued native JWTs valid again.
      await auth.createAuthIdentities({ app_metadata: { customer_id: id },
        provider_identities: [{ provider: native, entity_id: email }] })
    }
    const result = await auth.updateProvider(native,{ entity_id: email, password })
    if (!result.success || result.authIdentity?.app_metadata?.customer_id !== id) throw new AccountError(503,'IDENTITY_UNAVAILABLE')
  }

  async function address(id: string, addressId: string) {
    const [row] = await customers.listCustomerAddresses({ id: addressId, customer_id: id },{ take: 1 })
    if (!row || row.customer_id !== id) throw new AccountError(404,'ADDRESS_NOT_FOUND')
    return row
  }
  function clean(row: Awaited<ReturnType<typeof address>>): AccountAddress {
    return {
      id: row.id,
      address_name: row.address_name ?? null,
      first_name: row.first_name ?? null,
      last_name: row.last_name ?? null,
      company: row.company ?? null,
      address_1: row.address_1 ?? null,
      address_2: row.address_2 ?? null,
      city: row.city ?? null,
      province: row.province ?? null,
      postal_code: row.postal_code ?? null,
      phone: row.phone ?? null,
      country_code: row.country_code?.toUpperCase() ?? null,
      is_default_billing: row.is_default_billing,
      is_default_shipping: row.is_default_shipping,
    }
  }
  async function find(email: string) {
    try { return await customerByEmail(customers,email) }
    catch (error) { return mailboxFailure(error) }
  }
  function mailboxFailure(error: unknown): never {
    if (error instanceof AmbiguousCustomerEmail) {
      scope.resolve('logger').warn('Ambiguous customer mailbox')
      throw new AccountError(409,'IDENTITY_CONFLICT')
    }
    throw error
  }

  return {
    jwt, hasPassword, verifyPassword, writePassword, assertNoMfa, passwordProviders,
    removePasswordProviders: (providerIds: string[]) => auth.deleteProviderIdentities(providerIds),
    async identityCustomer(identityId: string) {
      const [identity] = await auth.listAuthIdentities({ id: [identityId] },{ take: 1, select:['app_metadata'] })
      const id = identity?.app_metadata?.customer_id
      return typeof id === 'string' ? id : undefined
    },
    async hasActiveProvider(identityId: string, provider: string | undefined) {
      const rows = await auth.listProviderIdentities({ auth_identity_id: identityId, ...(provider && { provider }) },
        { take: provider ? 1 : null, select: ['provider'] })
      return rows.some(row => row.provider !== 'wordpress')
    },
    find,
    get: (id: string) => customers.retrieveCustomer(id),
    async exists(email: string) {
      // Match the case-insensitive ownership lookup, including duplicate rows.
      const rows = await customers.listCustomers({ q:email },{ take:null })
      return rows.some(c => !c.deleted_at && c.email?.trim().toLowerCase() === email)
    },
    async ensure(email: string, googleName?: string, expectedId?: string) {
      const match = expectedId ? await find(email) :
        await resolveOrEnsureCustomer(customers,{customer_email:email}).catch(mailboxFailure)
      if (!match || (expectedId && match.id !== expectedId)) throw new AccountError(409,'IDENTITY_CONFLICT')
      const { id } = match
      const customer = await customers.retrieveCustomer(id)
      if (customer.email?.trim().toLowerCase() !== email) throw new AccountError(409,'IDENTITY_CONFLICT')
      // The resolver already prefers any existing member and rejects ambiguous
      // guests. Change both columns of the unique (email, has_account) key together.
      if (customer.has_account) return customer
      const changes = { has_account:true, email, first_name:googleName?.trim() || emailLocalPart(email), last_name:null }
      try {
        return await customers.updateCustomers(id,changes)
      } catch (error) {
        // A writer outside the account lock may have created a member. Never
        // switch owners mid-claim or retry the update against a different ID.
        if ((await find(email))?.id !== id) throw new AccountError(409,'IDENTITY_CONFLICT')
        throw error
      }
    },
    update: (id: string, data: ReturnType<typeof accountInput.profile>) => customers.updateCustomers(id,data),
    async addresses(id: string) {
      const rows = await customers.listCustomerAddresses({ customer_id: id }, { take: null, order: { id: 'ASC' } })
      return rows.filter(r => r.customer_id === id).map(clean)
    },
    async createAddress(id: string, data: ReturnType<typeof accountInput.createAddress>) {
      const existing = (
        await customers.listCustomerAddresses({ customer_id: id }, { take: null, order: { id: 'ASC' } })
      ).filter(r => r.customer_id === id)
      const incomingKey = accountAddressDedupKey(data)
      const duplicate = existing.find(row => accountAddressDedupKey(row) === incomingKey)
      if (duplicate) {
        const promoteShipping = data.is_default_shipping === true && !duplicate.is_default_shipping
        const promoteBilling = data.is_default_billing === true && !duplicate.is_default_billing
        if (promoteShipping || promoteBilling) {
          await updateCustomerAddressesWorkflow(scope).run({
            input: {
              selector: { id: duplicate.id, customer_id: id },
              update: {
                ...(promoteShipping ? { is_default_shipping: true } : {}),
                ...(promoteBilling ? { is_default_billing: true } : {}),
              },
            },
          })
          return clean(await address(id, duplicate.id))
        }
        return clean(duplicate)
      }
      const isFirstAddress = existing.length === 0
      const { result } = await createCustomerAddressesWorkflow(scope).run({
        input: {
          addresses: [{
            ...data,
            country_code: data.country_code.toLowerCase(),
            customer_id: id,
            ...(isFirstAddress ? { is_default_shipping: true, is_default_billing: true } : {}),
          }],
        },
      })
      return clean(await address(id, result[0].id))
    },
    async updateAddress(id: string, addressId: string, data: ReturnType<typeof accountInput.updateAddress>) {
      const existing = await address(id, addressId)
      const hasContentChange = Object.keys(data).some(
        key => key !== 'is_default_shipping' && key !== 'is_default_billing'
      )
      let normalizedPhone: string | undefined
      if (hasContentChange) {
        const pick = (key: keyof typeof data, fallback: string | null | undefined) => {
          if (Object.prototype.hasOwnProperty.call(data, key)) {
            const val = data[key]
            return typeof val === 'string' ? val : undefined
          }
          return typeof fallback === 'string' && fallback.trim() ? fallback : undefined
        }
        const merged: Record<string, unknown> = {
          first_name: pick('first_name', existing.first_name),
          last_name: pick('last_name', existing.last_name),
          address_1: pick('address_1', existing.address_1),
          city: pick('city', existing.city),
          country_code: (pick('country_code', existing.country_code) ?? '').toUpperCase(),
          phone: pick('phone', existing.phone),
        }
        for (const optKey of ['address_2', 'province', 'postal_code', 'company', 'address_name'] as const) {
          const val = pick(optKey, existing[optKey])
          if (val !== undefined) merged[optKey] = val
        }
        const validated = accountInput.createAddress(merged)
        normalizedPhone = validated.phone
      }
      await updateCustomerAddressesWorkflow(scope).run({
        input: {
          selector: { id: addressId, customer_id: id },
          update: {
            ...data,
            ...(data.country_code && { country_code: data.country_code.toLowerCase() }),
            ...(normalizedPhone && (data.phone !== undefined || existing.phone !== normalizedPhone)
              ? { phone: normalizedPhone }
              : {}),
          },
        },
      })
      return clean(await address(id, addressId))
    },
    async deleteAddress(id: string, addressId: string) {
      await address(id,addressId)
      await customers.deleteCustomerAddresses([addressId])
    },
  }
}
