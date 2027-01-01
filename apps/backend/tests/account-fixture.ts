import { createHmac, randomUUID } from 'node:crypto'
import { hash } from 'bcryptjs'
import { PGlite } from '@electric-sql/pglite'
import { MedusaError } from '@medusajs/framework/utils'
import { CustomerEmailPass } from '../src/modules/customer-emailpass'
import WordPressAuth from '../src/modules/wordpress-auth/service'
import { pgAccount, type PgAccountPool } from '../src/lib/auth/pg-account'
import { hashScryptPassword } from '../src/lib/auth/scrypt-password'
import { entityId } from '../src/lib/auth/ulid'
import type { Row } from '../src/modules/customization/store'
import type { AccountDependencies } from '../src/modules/customer-account/account'
import { Migration20261212200000 as V10 } from '../src/modules/customer-account/migrations/Migration20261212200000'
import { accountSchemaV8 } from '../src/modules/customer-account/schema-v8'
import { accountSchemaV7 } from '../src/modules/customer-account/schema-v7'

const NATIVE_AUTH_DDL = `
  CREATE TABLE public.customer (
    id text PRIMARY KEY,
    company_name text NULL,
    first_name text NULL,
    last_name text NULL,
    email text NULL,
    phone text NULL,
    has_account boolean NOT NULL DEFAULT false,
    metadata jsonb NULL,
    created_by text NULL,
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now(),
    deleted_at timestamptz NULL
  );
  CREATE TABLE public.customer_address (
    id text PRIMARY KEY,
    customer_id text NOT NULL,
    address_name text NULL,
    is_default_shipping boolean NOT NULL DEFAULT false,
    is_default_billing boolean NOT NULL DEFAULT false,
    company text NULL,
    first_name text NULL,
    last_name text NULL,
    address_1 text NULL,
    address_2 text NULL,
    city text NULL,
    country_code text NULL,
    province text NULL,
    postal_code text NULL,
    phone text NULL,
    metadata jsonb NULL,
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now(),
    deleted_at timestamptz NULL
  );
  CREATE UNIQUE INDEX "IDX_customer_address_unique_customer_billing"
    ON public.customer_address (customer_id) WHERE is_default_billing = true;
  CREATE UNIQUE INDEX "IDX_customer_address_unique_customer_shipping"
    ON public.customer_address (customer_id) WHERE is_default_shipping = true;
  CREATE TABLE public.auth_identity (
    id text PRIMARY KEY,
    app_metadata jsonb NULL,
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now(),
    deleted_at timestamptz NULL
  );
  CREATE TABLE public.provider_identity (
    id text PRIMARY KEY,
    entity_id text NOT NULL,
    provider text NOT NULL,
    auth_identity_id text NOT NULL REFERENCES public.auth_identity(id) ON UPDATE CASCADE ON DELETE CASCADE,
    user_metadata jsonb NULL,
    provider_metadata jsonb NULL,
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now(),
    deleted_at timestamptz NULL
  );
  CREATE UNIQUE INDEX "IDX_provider_identity_provider_entity_id"
    ON public.provider_identity (entity_id, provider);
  CREATE TABLE public.auth_mfa_factor (
    id text PRIMARY KEY,
    auth_identity_id text NOT NULL REFERENCES public.auth_identity(id) ON UPDATE CASCADE ON DELETE CASCADE,
    provider text NOT NULL,
    status text NOT NULL,
    provider_metadata jsonb NULL,
    metadata jsonb NULL,
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now(),
    deleted_at timestamptz NULL
  );
`

export async function accountFixture(pg: PGlite, secret: string, initialize = true) {
  if (initialize) {
    const migration = new V10(null!, null!)
    await migration.up()
    for (const sql of [...accountSchemaV7, ...accountSchemaV8, ...migration.getQueries()]) {
      await pg.query(String(sql))
    }
  }

  const nativePg = new PGlite()
  await nativePg.exec(NATIVE_AUTH_DDL)
  const originalClose = pg.close.bind(pg)
  pg.close = async () => {
    try {
      await nativePg.close()
    } finally {
      await originalClose()
    }
  }

  const users: Row[] = [
    { id: 'cus_account', email: 'pre@account.test', metadata: { private: 1 }, has_account: false },
  ]
  const providers: Row[] = []
  const addresses: Row[] = [
    {
      id: 'addr_other',
      customer_id: 'other',
      country_code: 'ca',
      metadata: { private: 1 },
      is_default_shipping: false,
      is_default_billing: false,
    },
  ]

  let lastUsersSnap = ''
  let lastAddressesSnap = ''

  async function pushUsersToDb() {
    const snap = JSON.stringify(users)
    if (snap === lastUsersSnap) return
    await nativePg.query('DELETE FROM public.customer')
    for (const u of users) {
      await nativePg.query(
        `INSERT INTO public.customer (id, company_name, first_name, last_name, email, phone, has_account, metadata, created_by, deleted_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8::jsonb, $9, $10)`,
        [
          u.id,
          u.company_name ?? null,
          u.first_name ?? null,
          u.last_name ?? null,
          u.email ?? null,
          u.phone ?? null,
          Boolean(u.has_account),
          u.metadata ? JSON.stringify(u.metadata) : null,
          u.created_by ?? null,
          u.deleted_at ?? null,
        ]
      )
    }
    lastUsersSnap = snap
  }

  async function pushAddressesToDb() {
    const snap = JSON.stringify(addresses)
    if (snap === lastAddressesSnap) return
    await nativePg.query('DELETE FROM public.customer_address')
    for (const a of addresses) {
      await nativePg.query(
        `INSERT INTO public.customer_address (
           id, customer_id, address_name, is_default_shipping, is_default_billing,
           company, first_name, last_name, address_1, address_2, city, country_code,
           province, postal_code, phone, metadata, deleted_at
         ) VALUES (
           $1, $2, $3, $4, $5,
           $6, $7, $8, $9, $10, $11, $12,
           $13, $14, $15, $16::jsonb, $17
         )`,
        [
          a.id,
          a.customer_id,
          a.address_name ?? null,
          Boolean(a.is_default_shipping),
          Boolean(a.is_default_billing),
          a.company ?? null,
          a.first_name ?? null,
          a.last_name ?? null,
          a.address_1 ?? null,
          a.address_2 ?? null,
          a.city ?? null,
          a.country_code ?? null,
          a.province ?? null,
          a.postal_code ?? null,
          a.phone ?? null,
          a.metadata ? JSON.stringify(a.metadata) : null,
          a.deleted_at ?? null,
        ]
      )
    }
    lastAddressesSnap = snap
  }

  function syncArrayInPlace(target: Row[], rows: Row[]) {
    const byId = new Map<string, Row>()
    for (const item of target) {
      if (typeof item.id === 'string') byId.set(item.id, item)
    }
    const next = rows.map(row => {
      const existing = typeof row.id === 'string' ? byId.get(row.id) : undefined
      if (existing) {
        for (const key of Object.keys(existing)) {
          if (!(key in row)) delete existing[key]
        }
        return Object.assign(existing, row)
      }
      return { ...row }
    })
    target.splice(0, target.length, ...next)
  }

  async function pullAllFromDb() {
    const [cRes, aRes, pRes] = await Promise.all([
      nativePg.query<Row>('SELECT * FROM public.customer ORDER BY created_at ASC, id ASC'),
      nativePg.query<Row>('SELECT * FROM public.customer_address ORDER BY id ASC'),
      nativePg.query<Row>('SELECT * FROM public.provider_identity ORDER BY created_at ASC, id ASC'),
    ])
    syncArrayInPlace(users, cRes.rows)
    syncArrayInPlace(addresses, aRes.rows)
    syncArrayInPlace(providers, pRes.rows)
    lastUsersSnap = JSON.stringify(users)
    lastAddressesSnap = JSON.stringify(addresses)
  }

  await pushUsersToDb()
  await pushAddressesToDb()

  const nativePool: PgAccountPool = {
    async query(sql: string, params?: unknown[]) {
      await pushUsersToDb()
      await pushAddressesToDb()
      const result = await nativePg.query(sql, params)
      if (!/^\s*SELECT\b/i.test(sql)) {
        await pullAllFromDb()
      }
      return result as any
    },
    async transaction(fn) {
      await pushUsersToDb()
      await pushAddressesToDb()
      const result = await nativePg.transaction(tx => fn(tx as any))
      await pullAllFromDb()
      return result
    },
  }

  const emailpass = new CustomerEmailPass({ logger: console }, { hashConfig: { logN: 10, r: 8, p: 1 } })
  const wp = new WordPressAuth()
  const providerStore = (provider: string) => ({
    async retrieve({ entity_id }: { entity_id: string }) {
      const { rows } = await nativePg.query<Row>(
        `SELECT p.*, a.app_metadata
         FROM public.provider_identity p
         JOIN public.auth_identity a ON a.id = p.auth_identity_id
         WHERE p.entity_id = $1 AND p.provider = $2
           AND p.deleted_at IS NULL AND a.deleted_at IS NULL
         LIMIT 1`,
        [entity_id, provider]
      )
      const row = rows[0]
      if (!row) throw new MedusaError(MedusaError.Types.NOT_FOUND, 'Identity missing')
      return {
        id: row.auth_identity_id,
        app_metadata: row.app_metadata,
        provider_identities: [row],
      }
    },
    async update(entity_id: string, input: Row) {
      const current = await this.retrieve({ entity_id })
      const pi = current.provider_identities[0]
      await nativePg.query(
        `UPDATE public.provider_identity
         SET provider_metadata = $2::jsonb, updated_at = now()
         WHERE id = $1`,
        [pi.id, JSON.stringify(input.provider_metadata ?? {})]
      )
      await pullAllFromDb()
      return this.retrieve({ entity_id })
    },
  })

  const auth = {
    async listAuthIdentities(f: Row) {
      const { rows } = f.id
        ? await nativePg.query<Row>(
            'SELECT * FROM public.auth_identity WHERE id = ANY($1::text[]) AND deleted_at IS NULL',
            [f.id]
          )
        : await nativePg.query<Row>(
            `SELECT * FROM public.auth_identity WHERE app_metadata->>'customer_id' = $1 AND deleted_at IS NULL`,
            [f.app_metadata?.customer_id]
          )
      const out: Row[] = []
      for (const row of rows) {
        const p = await nativePg.query<Row>(
          'SELECT * FROM public.provider_identity WHERE auth_identity_id = $1 AND deleted_at IS NULL',
          [row.id]
        )
        out.push({ ...row, provider_identities: p.rows })
      }
      return out
    },
    async createAuthIdentities(input: Row) {
      const id = entityId('authid')
      await nativePg.query(
        'INSERT INTO public.auth_identity (id, app_metadata) VALUES ($1, $2::jsonb)',
        [id, JSON.stringify(input.app_metadata ?? {})]
      )
      for (const provider of input.provider_identities ?? []) {
        await this.createProviderIdentities({ ...provider, auth_identity_id: id })
      }
      await pullAllFromDb()
      return { id, app_metadata: input.app_metadata ?? {} }
    },
    async retrieveAuthIdentity(id: string) {
      const { rows } = await nativePg.query<Row>(
        'SELECT * FROM public.auth_identity WHERE id = $1 AND deleted_at IS NULL',
        [id]
      )
      return rows[0]
    },
    async listAuthMfa(f?: Row) {
      const { rows } = f?.auth_identity_id
        ? await nativePg.query<Row>(
            `SELECT id FROM public.auth_mfa_factor WHERE auth_identity_id = $1 AND status = 'enabled' AND deleted_at IS NULL`,
            [f.auth_identity_id]
          )
        : await nativePg.query<Row>(
            `SELECT id FROM public.auth_mfa_factor WHERE status = 'enabled' AND deleted_at IS NULL`
          )
      return rows
    },
    async listProviderIdentities(f: Row) {
      const { rows } = await nativePg.query<Row>(
        'SELECT * FROM public.provider_identity WHERE deleted_at IS NULL'
      )
      return rows.filter(p => Object.entries(f).every(([k, v]) => p[k] === v))
    },
    async createProviderIdentities(input: Row) {
      const id = entityId('authprov')
      // Ensure parent auth_identity exists for fixtures like customization-api.test.ts
      await nativePg.query(
        `INSERT INTO public.auth_identity (id, app_metadata)
         VALUES ($1, '{}'::jsonb) ON CONFLICT (id) DO NOTHING`,
        [input.auth_identity_id]
      )
      await nativePg.query(
        `INSERT INTO public.provider_identity (id, entity_id, provider, auth_identity_id, provider_metadata, user_metadata)
         VALUES ($1, $2, $3, $4, $5::jsonb, $6::jsonb)`,
        [
          id,
          input.entity_id,
          input.provider,
          input.auth_identity_id,
          input.provider_metadata ? JSON.stringify(input.provider_metadata) : null,
          input.user_metadata ? JSON.stringify(input.user_metadata) : null,
        ]
      )
      await pullAllFromDb()
      return { id, ...input }
    },
    async deleteProviderIdentities(ids: string[]) {
      if (!ids.length) return
      await nativePg.query('DELETE FROM public.provider_identity WHERE id = ANY($1::text[])', [ids])
      await pullAllFromDb()
    },
    async updateProvider(provider: string, input: Row) {
      const passwordHash = await hashScryptPassword(input.password, { logN: 10, r: 8, p: 1 })
      const store = providerStore(provider)
      const current = await store.retrieve({ entity_id: input.entity_id })
      const pi = current.provider_identities[0]
      await store.update(input.entity_id, {
        provider_metadata: {
          ...(pi.provider_metadata ?? {}),
          password: passwordHash,
          password_updated_at: new Date().toISOString(),
        },
      })
      return { success: true, authIdentity: await store.retrieve({ entity_id: input.entity_id }) }
    },
    async authenticate(provider: string, input: Row) {
      return (provider === 'wordpress' ? wp : emailpass).authenticate(
        input,
        providerStore(provider) as any
      )
    },
  }

  const native = pgAccount({
    pool: nativePool,
    jwtSecret: secret,
    logger: console,
    hashConfig: { logN: 10, r: 8, p: 1 },
  })

  const messages: { email: string; purpose: string; code: string }[] = []
  const deps: AccountDependencies = {
    native,
    secret: 'fixture-otp-only',
    db: {
      run: run =>
        run({ query: pg.query.bind(pg), lock: async () => {}, transaction: fn => pg.transaction(fn) }),
    },
    mailer: () => async (email, purpose, code) => {
      messages.push({ email, purpose, code })
    },
    google: async token => ({
      hosted_domain: 'account.test',
      allow_nonce_less_native: true,
      email_authoritative: true,
      subject: 'subject',
      email: token === 'second' ? 'changed@account.test' : 'pre@account.test',
    }),
  }

  async function wordpress(email: string, password: string) {
    await pushUsersToDb()
    const customerId = entityId('cus')
    await nativePg.query(
      'INSERT INTO public.customer (id, email, has_account) VALUES ($1, $2, true)',
      [customerId, email]
    )
    const identity = await auth.createAuthIdentities({ app_metadata: { customer_id: customerId } })
    const password_hash =
      '$wp' + (await hash(createHmac('sha384', 'wp-sha384').update(password).digest('base64'), 4))
    await auth.createProviderIdentities({
      provider: 'wordpress',
      entity_id: email,
      auth_identity_id: identity.id,
      provider_metadata: { password_hash },
    })
    await pullAllFromDb()
  }

  async function setMfa(customerId: string, enabled: boolean) {
    await pushUsersToDb()
    const identities = await auth.listAuthIdentities({ app_metadata: { customer_id: customerId } })
    let authIdentityId = identities[0]?.id as string | undefined
    if (!authIdentityId && enabled) {
      authIdentityId = (await auth.createAuthIdentities({ app_metadata: { customer_id: customerId } })).id
    }
    if (!authIdentityId) return
    await nativePg.query('DELETE FROM public.auth_mfa_factor WHERE auth_identity_id = $1', [
      authIdentityId,
    ])
    if (enabled) {
      await nativePg.query(
        `INSERT INTO public.auth_mfa_factor (id, auth_identity_id, provider, status)
         VALUES ($1, $2, 'totp', 'enabled')`,
        [randomUUID(), authIdentityId]
      )
    }
  }

  return {
    deps,
    users,
    providers,
    messages,
    wordpress,
    addresses,
    auth,
    emailpass,
    nativePg,
    setMfa,
  }
}
