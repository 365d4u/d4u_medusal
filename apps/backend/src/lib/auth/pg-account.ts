import { randomUUID } from 'node:crypto'
import { sharedPool } from '../../db/pool'
import { emailLocalPart } from '../../modules/customer-account/customer-name'
import { AccountError, invalidCredentials } from '../../modules/customer-account/errors'
import { accountAddressDedupKey, accountInput, type AccountAddress } from '../../shared/contracts'
import { signHs256Jwt } from './jwt'
import {
  AmbiguousCustomerEmail,
  customerByEmailPg,
  resolveOrEnsureCustomerPg,
  type PgCustomerRecord,
  type PgQueryable,
} from './pg-customer-master'
import {
  hashScryptPassword,
  isValidScryptEnvelope,
  scryptPasswordOps,
  type ScryptHashConfig,
} from './scrypt-password'
import { entityId } from './ulid'

const native = 'customer-emailpass'
export const accessSeconds = 900

export interface PgAccountPool extends PgQueryable {
  connect?: () => Promise<PgQueryable & { release(err?: unknown): void }>
  transaction?: <T>(fn: (tx: PgQueryable) => Promise<T>) => Promise<T>
}

export interface PgAccountLogger {
  warn?(message: string): void
  error?(message: string): void
}

export interface PgAccountOptions {
  pool?: PgAccountPool
  jwtSecret?: string | Buffer
  logger?: PgAccountLogger
  hashConfig?: ScryptHashConfig
}

export interface PgProviderIdentityRow {
  id: string
  entity_id: string
  provider: string
  auth_identity_id: string
  provider_metadata: Record<string, unknown> | null
  user_metadata: Record<string, unknown> | null
  deleted_at?: Date | string | null
}

export interface PgAuthIdentityWithProviders {
  id: string
  app_metadata: Record<string, unknown> | null
  provider_identities: PgProviderIdentityRow[]
}

interface PgCustomerAddressRow {
  id: string
  customer_id: string
  address_name: string | null
  first_name: string | null
  last_name: string | null
  company: string | null
  address_1: string | null
  address_2: string | null
  city: string | null
  province: string | null
  postal_code: string | null
  phone: string | null
  country_code: string | null
  is_default_billing: boolean
  is_default_shipping: boolean
  deleted_at?: Date | string | null
}

export interface VerifiedEmailpassResult {
  success: boolean
  mfaBlocked?: boolean
  authIdentity?: {
    id: string
    app_metadata: Record<string, unknown> | null
  }
}

export async function verifyEmailpassCredentials(
  db: PgQueryable,
  provider: string,
  email: string,
  password: string,
  options: { checkMfa?: boolean } = {}
): Promise<VerifiedEmailpassResult> {
  if (typeof email !== 'string' || !email || typeof password !== 'string' || !password) {
    await scryptPasswordOps.verifyDummyScrypt(typeof password === 'string' ? password : '')
    return { success: false }
  }
  const { rows } = await db.query<{
    auth_identity_id: string
    app_metadata: Record<string, unknown> | null
    provider_metadata: Record<string, unknown> | null
  }>(
    `SELECT p.auth_identity_id, a.app_metadata, p.provider_metadata
     FROM public.provider_identity p
     JOIN public.auth_identity a ON a.id = p.auth_identity_id
     WHERE p.provider = $1 AND p.entity_id = $2
       AND p.deleted_at IS NULL AND a.deleted_at IS NULL
     LIMIT 1`,
    [provider, email]
  )
  const row = rows[0]
  const matched = await scryptPasswordOps.verifyScryptPassword(row?.provider_metadata?.password, password)
  if (!row || !matched) {
    return { success: false }
  }
  if (options.checkMfa) {
    const mfa = await db.query(
      `SELECT 1 FROM public.auth_mfa_factor
       WHERE auth_identity_id = $1 AND status = 'enabled' AND deleted_at IS NULL
       LIMIT 1`,
      [row.auth_identity_id]
    )
    if (mfa.rows.length > 0) {
      return { success: false, mfaBlocked: true }
    }
  }
  return {
    success: true,
    authIdentity: {
      id: row.auth_identity_id,
      app_metadata: row.app_metadata,
    },
  }
}

async function withTransaction<T>(
  pool: PgAccountPool,
  fn: (tx: PgQueryable) => Promise<T>
): Promise<T> {
  if (typeof pool.connect === 'function') {
    const client = await pool.connect()
    let discard = false
    try {
      await client.query('BEGIN')
      const result = await fn(client)
      const commit = (await client.query('COMMIT')) as { command?: string }
      if (commit.command !== undefined && commit.command !== 'COMMIT') {
        throw new Error('Database rolled back the transaction')
      }
      return result
    } catch (error) {
      try {
        await client.query('ROLLBACK')
      } catch {
        discard = true
      }
      throw error
    } finally {
      client.release(discard)
    }
  }
  if (typeof pool.transaction === 'function') {
    return pool.transaction(fn)
  }
  await pool.query('BEGIN')
  try {
    const result = await fn(pool)
    await pool.query('COMMIT')
    return result
  } catch (error) {
    try {
      await pool.query('ROLLBACK')
    } catch {
      // Ignore rollback failure after an earlier error.
    }
    throw error
  }
}

const PROFILE_COLUMNS = ['first_name', 'last_name', 'phone', 'company_name'] as const
const ADDRESS_UPDATE_COLUMNS = [
  'address_name',
  'company',
  'first_name',
  'last_name',
  'address_1',
  'address_2',
  'city',
  'country_code',
  'province',
  'postal_code',
  'phone',
  'is_default_shipping',
  'is_default_billing',
] as const

function cleanAddress(row: PgCustomerAddressRow): AccountAddress {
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
    is_default_billing: Boolean(row.is_default_billing),
    is_default_shipping: Boolean(row.is_default_shipping),
  }
}

export function pgAccount(options: PgAccountOptions = {}) {
  const getPool = (): PgAccountPool => options.pool ?? sharedPool()
  const resolveJwtSecret = (): string | Buffer => {
    const secret = options.jwtSecret ?? process.env.JWT_SECRET
    if ((typeof secret !== 'string' || !secret) && (!Buffer.isBuffer(secret) || !secret.length)) {
      throw new AccountError(503, 'IDENTITY_UNAVAILABLE')
    }
    return secret
  }

  async function identities(id: string): Promise<PgAuthIdentityWithProviders[]> {
    const db = getPool()
    const { rows: authRows } = await db.query<{
      id: string
      app_metadata: Record<string, unknown> | null
    }>(
      `SELECT id, app_metadata
       FROM public.auth_identity
       WHERE deleted_at IS NULL AND app_metadata->>'customer_id' = $1`,
      [id]
    )
    if (!authRows.length) return []
    const authIds = authRows.map(r => r.id)
    const { rows: providerRows } = await db.query<PgProviderIdentityRow>(
      `SELECT id, entity_id, provider, auth_identity_id, provider_metadata, user_metadata
       FROM public.provider_identity
       WHERE deleted_at IS NULL AND auth_identity_id = ANY($1::text[])`,
      [authIds]
    )
    const byAuth = new Map<string, PgProviderIdentityRow[]>()
    for (const row of providerRows) {
      const list = byAuth.get(row.auth_identity_id) ?? []
      list.push(row)
      byAuth.set(row.auth_identity_id, list)
    }
    return authRows.map(a => ({
      id: a.id,
      app_metadata: a.app_metadata,
      provider_identities: byAuth.get(a.id) ?? [],
    }))
  }

  async function bound(id: string): Promise<PgAuthIdentityWithProviders[]> {
    const rows = await identities(id)
    if (rows.some(i => i.app_metadata?.customer_id !== id)) {
      throw new AccountError(503, 'IDENTITY_UNAVAILABLE')
    }
    return rows
  }

  async function passwordProviders(id: string): Promise<PgProviderIdentityRow[]> {
    return (await bound(id)).flatMap(i => i.provider_identities)
  }

  async function assertNoMfa(id: string, rows?: PgAuthIdentityWithProviders[]): Promise<void> {
    const list = rows ?? (await bound(id))
    if (!list.length) return
    const authIds = list.map(i => i.id)
    const { rows: factors } = await getPool().query(
      `SELECT 1 FROM public.auth_mfa_factor
       WHERE auth_identity_id = ANY($1::text[]) AND status = 'enabled' AND deleted_at IS NULL
       LIMIT 1`,
      [authIds]
    )
    if (factors.length) {
      throw new AccountError(403, 'MFA_REQUIRED')
    }
  }

  async function jwt(
    id: string,
    session: { d4u_session_id: string; d4u_family_id: string; d4u_session_version: number }
  ): Promise<string> {
    const rows = await bound(id)
    await assertNoMfa(id, rows)
    let identity = rows.find(i => i.provider_identities.some(p => p.provider === native)) ?? rows[0]
    if (!identity) {
      const newId = entityId('authid')
      await getPool().query(
        `INSERT INTO public.auth_identity (id, app_metadata, created_at, updated_at)
         VALUES ($1, $2::jsonb, now(), now())`,
        [newId, JSON.stringify({ customer_id: id })]
      )
      identity = { id: newId, app_metadata: { customer_id: id }, provider_identities: [] }
    }
    const secret = resolveJwtSecret()
    // Only the account refresh endpoint can extend these tokens. Deliberately
    // omits auth_provider so generic token exchange cannot refresh it.
    return signHs256Jwt(
      {
        actor_id: id,
        actor_type: 'customer',
        auth_identity_id: identity.id,
        app_metadata: { customer_id: id, ...session, d4u_account_access: true },
        user_metadata: {},
        d4u_account_access: true,
        jti: randomUUID(),
      },
      secret,
      { expiresInSeconds: accessSeconds }
    )
  }

  async function hasPassword(id: string, email: string): Promise<boolean> {
    const normalized = email.trim().toLowerCase()
    return (await passwordProviders(id)).some(p => {
      if (p.provider !== native || p.entity_id !== normalized) return false
      return isValidScryptEnvelope(p.provider_metadata?.password)
    })
  }

  async function verifyPassword(
    id: string | undefined,
    email: string,
    password: string
  ): Promise<void> {
    const result = await verifyEmailpassCredentials(getPool(), native, email, password, {
      checkMfa: true,
    })
    if (!id || !result.success || result.authIdentity?.app_metadata?.customer_id !== id) {
      throw invalidCredentials()
    }
  }

  async function writePassword(id: string, email: string, password: string): Promise<void> {
    const db = getPool()
    const rows = await bound(id)
    const linked = rows.flatMap(i => i.provider_identities)
    // Query without deleted_at filter too because IDX_provider_identity_provider_entity_id
    // is a non-partial unique index on (entity_id, provider).
    const { rows: existingRows } = await db.query<PgProviderIdentityRow>(
      `SELECT id, entity_id, provider, auth_identity_id, provider_metadata, user_metadata, deleted_at
       FROM public.provider_identity
       WHERE entity_id = $1 AND provider = $2`,
      [email, native]
    )
    const existing = existingRows[0]
    const alreadyBound = Boolean(
      existing && !existing.deleted_at && linked.some(p => p.id === existing.id)
    )
    if (existing && !alreadyBound) {
      if (!existing.deleted_at) {
        const { rows: otherRows } = await db.query<{
          id: string
          app_metadata: Record<string, unknown> | null
        }>(
          `SELECT id, app_metadata FROM public.auth_identity WHERE id = $1 AND deleted_at IS NULL LIMIT 1`,
          [existing.auth_identity_id]
        )
        const other = otherRows[0]
        if (other && Object.keys(other.app_metadata ?? {}).length > 0) {
          throw new AccountError(409, 'IDENTITY_CONFLICT')
        }
      }
      // Physical DELETE required because IDX_provider_identity_provider_entity_id has no deleted_at filter.
      await db.query(`DELETE FROM public.provider_identity WHERE id = ANY($1::text[])`, [
        [existing.id],
      ])
    }

    let providerRowId = alreadyBound ? existing.id : ''
    let existingMeta = alreadyBound ? (existing.provider_metadata ?? {}) : {}

    if (!alreadyBound) {
      // Reusing an identity after takeover would make its late-issued native JWTs valid again.
      const newAuthId = entityId('authid')
      const newProvId = entityId('authprov')
      await withTransaction(db, async tx => {
        await tx.query(
          `INSERT INTO public.auth_identity (id, app_metadata, created_at, updated_at)
           VALUES ($1, $2::jsonb, now(), now())`,
          [newAuthId, JSON.stringify({ customer_id: id })]
        )
        await tx.query(
          `INSERT INTO public.provider_identity (id, entity_id, provider, auth_identity_id, provider_metadata, created_at, updated_at)
           VALUES ($1, $2, $3, $4, $5::jsonb, now(), now())`,
          [newProvId, email, native, newAuthId, JSON.stringify({})]
        )
      })
      providerRowId = newProvId
      existingMeta = {}
    }

    const passwordHash = await hashScryptPassword(password, options.hashConfig)
    const nextMeta = {
      ...existingMeta,
      password: passwordHash,
      password_updated_at: new Date().toISOString(),
    }
    const { rows: updated } = await db.query<{ customer_id: string | null }>(
      `UPDATE public.provider_identity p
       SET provider_metadata = $2::jsonb, updated_at = now()
       FROM public.auth_identity a
       WHERE p.id = $1 AND p.auth_identity_id = a.id
         AND p.deleted_at IS NULL AND a.deleted_at IS NULL
       RETURNING a.app_metadata->>'customer_id' AS customer_id`,
      [providerRowId, JSON.stringify(nextMeta)]
    )
    if (!updated.length || updated[0].customer_id !== id) {
      throw new AccountError(503, 'IDENTITY_UNAVAILABLE')
    }
  }

  async function removePasswordProviders(providerIds: string[]): Promise<void> {
    if (!providerIds.length) return
    // Physical DELETE required because IDX_provider_identity_provider_entity_id has no deleted_at filter.
    await getPool().query(`DELETE FROM public.provider_identity WHERE id = ANY($1::text[])`, [
      providerIds,
    ])
  }

  async function identityCustomer(identityId: string): Promise<string | undefined> {
    const { rows } = await getPool().query<{ app_metadata: Record<string, unknown> | null }>(
      `SELECT app_metadata FROM public.auth_identity WHERE id = $1 AND deleted_at IS NULL LIMIT 1`,
      [identityId]
    )
    const id = rows[0]?.app_metadata?.customer_id
    return typeof id === 'string' ? id : undefined
  }

  async function hasActiveProvider(
    identityId: string,
    provider: string | undefined
  ): Promise<boolean> {
    const db = getPool()
    const { rows } = provider
      ? await db.query<{ provider: string }>(
          `SELECT provider FROM public.provider_identity
           WHERE auth_identity_id = $1 AND provider = $2 AND deleted_at IS NULL
           LIMIT 1`,
          [identityId, provider]
        )
      : await db.query<{ provider: string }>(
          `SELECT provider FROM public.provider_identity
           WHERE auth_identity_id = $1 AND deleted_at IS NULL`,
          [identityId]
        )
    return rows.some(row => row.provider !== 'wordpress')
  }

  function mailboxFailure(error: unknown): never {
    if (error instanceof AmbiguousCustomerEmail) {
      options.logger?.warn?.('Ambiguous customer mailbox')
      throw new AccountError(409, 'IDENTITY_CONFLICT')
    }
    throw error
  }

  async function find(email: string): Promise<PgCustomerRecord | undefined> {
    try {
      return await customerByEmailPg(getPool(), email)
    } catch (error) {
      return mailboxFailure(error)
    }
  }

  async function get(id: string): Promise<PgCustomerRecord> {
    const { rows } = await getPool().query<PgCustomerRecord>(
      `SELECT * FROM public.customer WHERE id = $1 AND deleted_at IS NULL LIMIT 1`,
      [id]
    )
    if (!rows[0]) {
      throw new AccountError(404, 'CUSTOMER_NOT_FOUND')
    }
    return rows[0]
  }

  async function listCustomers(filter: { email?: string; id?: string } = {}): Promise<PgCustomerRecord[]> {
    const clauses = ['deleted_at IS NULL']
    const values: unknown[] = []
    if (filter.id !== undefined) {
      values.push(filter.id)
      clauses.push(`id = $${values.length}`)
    }
    if (filter.email !== undefined) {
      values.push(filter.email.trim().toLowerCase())
      clauses.push(`lower(btrim(email)) = $${values.length}`)
    }
    const { rows } = await getPool().query<PgCustomerRecord>(
      `SELECT * FROM public.customer WHERE ${clauses.join(' AND ')} ORDER BY id ASC`,
      values
    )
    return rows
  }

  async function exists(email: string): Promise<boolean> {
    const normalized = email.trim().toLowerCase()
    const { rows } = await getPool().query(
      `SELECT 1 FROM public.customer WHERE lower(btrim(email)) = $1 AND deleted_at IS NULL LIMIT 1`,
      [normalized]
    )
    return rows.length > 0
  }

  async function ensure(
    email: string,
    googleName?: string,
    expectedId?: string
  ): Promise<PgCustomerRecord> {
    const normalized = email.trim().toLowerCase()
    const db = getPool()
    const match = expectedId
      ? await find(normalized)
      : await resolveOrEnsureCustomerPg(db, { customer_email: normalized }).catch(mailboxFailure)
    if (!match || (expectedId && match.id !== expectedId)) {
      throw new AccountError(409, 'IDENTITY_CONFLICT')
    }
    const { id } = match
    const customer = await get(id)
    if (customer.email?.trim().toLowerCase() !== normalized) {
      throw new AccountError(409, 'IDENTITY_CONFLICT')
    }
    if (customer.has_account) return customer
    const firstName = googleName?.trim() || emailLocalPart(normalized)
    try {
      const { rows } = await db.query<PgCustomerRecord>(
        `UPDATE public.customer
         SET has_account = true, email = $2, first_name = $3, last_name = NULL, updated_at = now()
         WHERE id = $1 AND deleted_at IS NULL
         RETURNING *`,
        [id, normalized, firstName]
      )
      if (!rows[0]) throw new AccountError(409, 'IDENTITY_CONFLICT')
      return rows[0]
    } catch (error) {
      if ((await find(normalized))?.id !== id) throw new AccountError(409, 'IDENTITY_CONFLICT')
      throw error
    }
  }

  async function update(
    id: string,
    data: ReturnType<typeof accountInput.profile>
  ): Promise<PgCustomerRecord> {
    const sets: string[] = []
    const values: unknown[] = [id]
    for (const column of PROFILE_COLUMNS) {
      if (Object.prototype.hasOwnProperty.call(data, column)) {
        const val = (data as Record<string, unknown>)[column]
        if (val !== undefined) {
          values.push(val)
          sets.push(`${column} = $${values.length}`)
        }
      }
    }
    if (!sets.length) {
      return get(id)
    }
    sets.push('updated_at = now()')
    const { rows } = await getPool().query<PgCustomerRecord>(
      `UPDATE public.customer SET ${sets.join(', ')} WHERE id = $1 AND deleted_at IS NULL RETURNING *`,
      values
    )
    if (!rows[0]) throw new AccountError(404, 'CUSTOMER_NOT_FOUND')
    return rows[0]
  }

  async function address(
    db: PgQueryable,
    id: string,
    addressId: string
  ): Promise<PgCustomerAddressRow> {
    const { rows } = await db.query<PgCustomerAddressRow>(
      `SELECT * FROM public.customer_address
       WHERE id = $1 AND customer_id = $2 AND deleted_at IS NULL
       LIMIT 1`,
      [addressId, id]
    )
    if (!rows[0] || rows[0].customer_id !== id) {
      throw new AccountError(404, 'ADDRESS_NOT_FOUND')
    }
    return rows[0]
  }

  async function addresses(id: string): Promise<AccountAddress[]> {
    const { rows } = await getPool().query<PgCustomerAddressRow>(
      `SELECT * FROM public.customer_address
       WHERE customer_id = $1 AND deleted_at IS NULL
       ORDER BY id ASC`,
      [id]
    )
    return rows.filter(r => r.customer_id === id).map(cleanAddress)
  }

  async function createAddress(
    id: string,
    data: ReturnType<typeof accountInput.createAddress>
  ): Promise<AccountAddress> {
    return withTransaction(getPool(), async tx => {
      const { rows: existing } = await tx.query<PgCustomerAddressRow>(
        `SELECT * FROM public.customer_address
         WHERE customer_id = $1 AND deleted_at IS NULL
         ORDER BY id ASC`,
        [id]
      )
      const incomingKey = accountAddressDedupKey(data)
      const duplicate = existing.find(row => accountAddressDedupKey(row) === incomingKey)
      if (duplicate) {
        const promoteShipping = data.is_default_shipping === true && !duplicate.is_default_shipping
        const promoteBilling = data.is_default_billing === true && !duplicate.is_default_billing
        if (promoteShipping || promoteBilling) {
          if (promoteShipping) {
            await tx.query(
              `UPDATE public.customer_address
               SET is_default_shipping = false, updated_at = now()
               WHERE customer_id = $1 AND is_default_shipping = true AND id <> $2`,
              [id, duplicate.id]
            )
          }
          if (promoteBilling) {
            await tx.query(
              `UPDATE public.customer_address
               SET is_default_billing = false, updated_at = now()
               WHERE customer_id = $1 AND is_default_billing = true AND id <> $2`,
              [id, duplicate.id]
            )
          }
          const sets: string[] = []
          const params: unknown[] = [duplicate.id, id]
          if (promoteShipping) {
            params.push(true)
            sets.push(`is_default_shipping = $${params.length}`)
          }
          if (promoteBilling) {
            params.push(true)
            sets.push(`is_default_billing = $${params.length}`)
          }
          sets.push('updated_at = now()')
          const { rows: updated } = await tx.query<PgCustomerAddressRow>(
            `UPDATE public.customer_address
             SET ${sets.join(', ')}
             WHERE id = $1 AND customer_id = $2 AND deleted_at IS NULL
             RETURNING *`,
            params
          )
          return cleanAddress(updated[0] ?? (await address(tx, id, duplicate.id)))
        }
        return cleanAddress(duplicate)
      }

      const isFirstAddress = existing.length === 0
      const isDefaultShipping = isFirstAddress ? true : Boolean(data.is_default_shipping)
      const isDefaultBilling = isFirstAddress ? true : Boolean(data.is_default_billing)

      // Atomically clear prior defaults before insert to satisfy partial unique indexes.
      if (isDefaultShipping) {
        await tx.query(
          `UPDATE public.customer_address
           SET is_default_shipping = false, updated_at = now()
           WHERE customer_id = $1 AND is_default_shipping = true`,
          [id]
        )
      }
      if (isDefaultBilling) {
        await tx.query(
          `UPDATE public.customer_address
           SET is_default_billing = false, updated_at = now()
           WHERE customer_id = $1 AND is_default_billing = true`,
          [id]
        )
      }

      const newAddrId = entityId('cuaddr')
      const { rows: inserted } = await tx.query<PgCustomerAddressRow>(
        `INSERT INTO public.customer_address (
           id, customer_id, address_name, company, first_name, last_name,
           address_1, address_2, city, country_code, province, postal_code,
           phone, is_default_shipping, is_default_billing, created_at, updated_at
         ) VALUES (
           $1, $2, $3, $4, $5, $6,
           $7, $8, $9, $10, $11, $12,
           $13, $14, $15, now(), now()
         )
         RETURNING *`,
        [
          newAddrId,
          id,
          data.address_name ?? null,
          data.company ?? null,
          data.first_name ?? null,
          data.last_name ?? null,
          data.address_1 ?? null,
          data.address_2 ?? null,
          data.city ?? null,
          data.country_code.toLowerCase(),
          data.province ?? null,
          data.postal_code ?? null,
          data.phone ?? null,
          isDefaultShipping,
          isDefaultBilling,
        ]
      )
      return cleanAddress(inserted[0])
    })
  }

  async function updateAddress(
    id: string,
    addressId: string,
    data: ReturnType<typeof accountInput.updateAddress>
  ): Promise<AccountAddress> {
    return withTransaction(getPool(), async tx => {
      const existing = await address(tx, id, addressId)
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

      if (data.is_default_shipping === true) {
        await tx.query(
          `UPDATE public.customer_address
           SET is_default_shipping = false, updated_at = now()
           WHERE customer_id = $1 AND is_default_shipping = true AND id <> $2`,
          [id, addressId]
        )
      }
      if (data.is_default_billing === true) {
        await tx.query(
          `UPDATE public.customer_address
           SET is_default_billing = false, updated_at = now()
           WHERE customer_id = $1 AND is_default_billing = true AND id <> $2`,
          [id, addressId]
        )
      }

      const patch: Record<string, unknown> = {
        ...data,
        ...(data.country_code ? { country_code: data.country_code.toLowerCase() } : {}),
        ...(normalizedPhone && (data.phone !== undefined || existing.phone !== normalizedPhone)
          ? { phone: normalizedPhone }
          : {}),
      }

      const sets: string[] = []
      const params: unknown[] = [addressId, id]
      for (const column of ADDRESS_UPDATE_COLUMNS) {
        if (Object.prototype.hasOwnProperty.call(patch, column) && patch[column] !== undefined) {
          params.push(patch[column])
          sets.push(`${column} = $${params.length}`)
        }
      }
      if (!sets.length) {
        return cleanAddress(existing)
      }
      sets.push('updated_at = now()')
      const { rows: updated } = await tx.query<PgCustomerAddressRow>(
        `UPDATE public.customer_address
         SET ${sets.join(', ')}
         WHERE id = $1 AND customer_id = $2 AND deleted_at IS NULL
         RETURNING *`,
        params
      )
      return cleanAddress(updated[0] ?? (await address(tx, id, addressId)))
    })
  }

  async function deleteAddress(id: string, addressId: string): Promise<void> {
    // Physical DELETE required because default shipping/billing partial unique indexes
    // do not filter by deleted_at IS NULL.
    const { rows } = await getPool().query<{ id: string }>(
      `DELETE FROM public.customer_address WHERE id = $1 AND customer_id = $2 RETURNING id`,
      [addressId, id]
    )
    if (!rows.length) {
      throw new AccountError(404, 'ADDRESS_NOT_FOUND')
    }
  }

  return {
    jwt,
    issueAccessToken: jwt,
    hasPassword,
    verifyPassword,
    writePassword,
    assertNoMfa,
    passwordProviders,
    removePasswordProviders,
    identityCustomer,
    hasActiveProvider,
    find,
    get,
    retrieveCustomer: get,
    listCustomers,
    exists,
    ensure,
    update,
    updateProfile: update,
    addresses,
    createAddress,
    updateAddress,
    deleteAddress,
  }
}

export type PgAccountAdapter = ReturnType<typeof pgAccount>
