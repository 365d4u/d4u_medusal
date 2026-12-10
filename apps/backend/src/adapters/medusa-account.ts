import { randomUUID } from 'node:crypto'
import { generateJwtToken, Modules } from '@medusajs/framework/utils'
import type { IAuthModuleService, ICustomerModuleService, MedusaContainer } from '@medusajs/framework/types'
import { createCustomerAddressesWorkflow, updateCustomerAddressesWorkflow } from '@medusajs/medusa/core-flows'
import { AmbiguousCustomerEmail, customerByEmail, resolveOrEnsureCustomer } from './medusa-customization-acl'
import { AccountError, invalidCredentials } from '../modules/customer-account/errors'
import type { AccountAddress, accountInput } from '../shared/contracts'

const native = 'customer-emailpass'
const legacy = 'wordpress'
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
    const identity = rows[0] ?? await auth.createAuthIdentities({ app_metadata: { customer_id: id } })
    const http = scope.resolve('configModule').projectConfig.http
    // Only the account refresh endpoint can extend these tokens. Medusa's
    // generic token exchange requires an auth_provider claim.
    return generateJwtToken({ actor_id: id, actor_type: 'customer', auth_identity_id: identity.id,
      app_metadata: { customer_id: id, ...session, d4u_account_access: true }, user_metadata: {}, d4u_account_access: true, jti: randomUUID() },
    { secret: http.jwtSecret, jwtOptions: http.jwtOptions, expiresIn: accessSeconds })
  }
  async function hasPassword(id: string) {
    return (await passwordProviders(id)).some(p => (p.provider === native && Boolean(p.provider_metadata?.password)) ||
      (p.provider === legacy && Boolean(p.provider_metadata?.password_hash)))
  }
  async function verifyPassword(id: string, email: string, password: string, wpRetired: boolean) {
    const providers = await passwordProviders(id)
    const provider = providers.some(p => p.provider === native) ? native : legacy
    if (provider === legacy && wpRetired) throw invalidCredentials()

    const result = await auth.authenticate(provider, { body: { email, password } })
    if (!result.success || result.authIdentity?.app_metadata?.customer_id !== id) throw invalidCredentials()
    if (result.mfaChallenge || result.location) throw invalidCredentials()
    return { migrated: provider === legacy }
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
    // Disable the old credential before the independent native password commit.
    // A partial provider failure can then only require another verified reset.
    const old = linked.filter(p => p.provider === legacy).map(p => p.id)
    if (old.length) await auth.deleteProviderIdentities(old)
    const result = await auth.updateProvider(native,{ entity_id: email, password })
    if (!result.success) throw new AccountError(503,'IDENTITY_UNAVAILABLE')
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
  return {
    jwt, hasPassword, verifyPassword, writePassword, assertNoMfa, passwordProviders,
    removePasswordProviders: (providerIds: string[]) => auth.deleteProviderIdentities(providerIds),
    async identityCustomer(identityId: string) {
      const [identity] = await auth.listAuthIdentities({ id: [identityId] },{ take: 1, select:['app_metadata'] })
      const id = identity?.app_metadata?.customer_id
      return typeof id === 'string' ? id : undefined
    },
    async hasActiveProvider(identityId: string, provider: string | undefined, wordpressRetired: boolean) {
      const rows = await auth.listProviderIdentities({ auth_identity_id: identityId, ...(provider && { provider }) },
        { take: provider ? 1 : null, select: ['provider'] })
      return rows.some(row => row.provider !== legacy || !wordpressRetired)
    },
    async find(email: string) {
      try { return await customerByEmail(customers,email) }
      catch (error) {
        if (error instanceof AmbiguousCustomerEmail) throw new AccountError(409,'IDENTITY_CONFLICT')
        throw error
      }
    },
    get: (id: string) => customers.retrieveCustomer(id),
    async exists(email: string) { return Boolean((await customers.listCustomers({ email }, { take: 1 })).length) },
    async ensure(email: string, names?: { first_name?: string; last_name?: string }) {
      const { id } = await resolveOrEnsureCustomer(customers,{ customer_email: email }).catch(error => {
        if (error instanceof AmbiguousCustomerEmail) throw new AccountError(409,'IDENTITY_CONFLICT')
        throw error
      })
      const customer = await customers.retrieveCustomer(id)
      const changes = {
        ...(!customer.has_account && { has_account: true }),
        ...(!customer.first_name && names?.first_name && { first_name: names.first_name }),
        ...(!customer.last_name && names?.last_name && { last_name: names.last_name }),
      }
      return Object.keys(changes).length ? customers.updateCustomers(id,changes) : customer
    },
    update: (id: string, data: ReturnType<typeof accountInput.profile>) => customers.updateCustomers(id,data),
    async addresses(id: string) {
      const rows = await customers.listCustomerAddresses({ customer_id: id }, { take: null, order: { id: 'ASC' } })
      return rows.filter(r => r.customer_id === id).map(clean)
    },
    async createAddress(id: string, data: ReturnType<typeof accountInput.createAddress>) {
      const { result } = await createCustomerAddressesWorkflow(scope).run({ input: {
        addresses: [{ ...data, country_code: data.country_code.toLowerCase(), customer_id: id }] } })
      return clean(await address(id,result[0].id))
    },
    async updateAddress(id: string, addressId: string, data: ReturnType<typeof accountInput.updateAddress>) {
      await address(id,addressId)
      await updateCustomerAddressesWorkflow(scope).run({ input: { selector: { id: addressId, customer_id: id },
        update: { ...data, ...(data.country_code && { country_code: data.country_code.toLowerCase() }) } } })
      return clean(await address(id,addressId))
    },
    async deleteAddress(id: string, addressId: string) {
      await address(id,addressId)
      await customers.deleteCustomerAddresses([addressId])
    },
  }
}
