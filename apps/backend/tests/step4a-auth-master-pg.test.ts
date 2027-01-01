import assert from 'node:assert/strict'
import { createHmac, randomUUID } from 'node:crypto'
import { readdirSync, readFileSync } from 'node:fs'
import { join, relative, resolve } from 'node:path'
import { test } from 'node:test'
import { PGlite } from '@electric-sql/pglite'
import { getAuthContextFromJwtToken } from '@medusajs/framework/http'
import { generateJwtToken } from '@medusajs/framework/utils'
import { entityId, ulid } from '../src/lib/auth/ulid'
import {
  DEFAULT_SCRYPT_CONFIG,
  hashScryptPassword,
  isValidScryptEnvelope,
  verifyDummyScrypt,
  verifyScryptPassword,
} from '../src/lib/auth/scrypt-password'
import {
  signHs256Jwt,
  verifyCustomerBearerToken,
  verifyHs256Jwt,
} from '../src/lib/auth/jwt'
import {
  AmbiguousCustomerEmail,
  customerByEmailPg,
  resolveOrEnsureCustomerPg,
  type PgQueryable,
} from '../src/lib/auth/pg-customer-master'
import {
  accessSeconds,
  pgAccount,
  verifyEmailpassCredentials,
} from '../src/lib/auth/pg-account'
import { accounts } from '../src/modules/customer-account/account'
import { accountEndpoint } from '../src/lib/account-http'
import { accountInput } from '../src/shared/contracts'
import { database, sha256 } from '../src/modules/payment-shared/security'
import { iamConfig } from '../src/modules/staff-iam/config'
import { login as staffIamLogin } from '../src/modules/staff-iam/sessions'
import { Migration20261214150000 } from '../src/modules/staff-iam/migrations/Migration20261214150000'
import { Migration20261214210000 } from '../src/modules/staff-iam/migrations/Migration20261214210000'
import { Migration20261216210000 } from '../src/modules/staff-iam/migrations/Migration20261216210000'
import { Migration20261220180000 } from '../src/modules/staff-iam/migrations/Migration20261220180000'
import { wooMobileLogin } from '../src/compat/woo-mobile/auth'

const FULL_MEDUSA_MASTER_DDL = `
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
  CREATE UNIQUE INDEX "IDX_customer_email_has_account_unique"
    ON public.customer (email, has_account) WHERE deleted_at IS NULL;

  CREATE TABLE public.customer_address (
    id text PRIMARY KEY,
    customer_id text NOT NULL REFERENCES public.customer(id) ON UPDATE CASCADE ON DELETE CASCADE,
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
  -- Mirrors production Medusa partial unique indexes (NO deleted_at filter!).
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
  -- Mirrors production Medusa non-partial unique index (NO deleted_at filter!).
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

test('ULID and entityId generate monotonic Crockford Base32 IDs with exact prefixes', () => {
  const ts = 1767225600000
  const a = ulid(ts)
  const b = ulid(ts)
  const c = ulid(ts + 1)
  assert.match(a, /^[0-9A-HJKMNP-TV-Z]{26}$/)
  assert.match(b, /^[0-9A-HJKMNP-TV-Z]{26}$/)
  assert.ok(b > a, 'same-ms ULIDs must be strictly monotonic')
  assert.ok(c > b, 'later-ms ULIDs must sort after earlier-ms ULIDs')

  for (const [input, expected] of [
    ['cus', 'cus_'],
    ['cus_', 'cus_'],
    ['cuaddr', 'cuaddr_'],
    ['authid', 'authid_'],
    ['authprov', 'authprov_'],
  ] as const) {
    const id = entityId(input)
    assert.ok(id.startsWith(expected))
    assert.match(id.slice(expected.length), /^[0-9A-HJKMNP-TV-Z]{26}$/)
  }
})

test('scrypt-kdf 96-byte envelope is 100% byte-level bidirectionally compatible with scrypt-kdf@4.0.0', async () => {
  // Dynamic import avoids CJS/ESM friction while loading the exact scrypt-kdf package Medusa uses.
  const Scrypt = (await (Function('return import("scrypt-kdf")')() as Promise<{
    default: {
      kdf(pass: string, params: { logN: number; r?: number; p?: number }): Promise<Uint8Array>
      verify(key: string | Uint8Array, pass: string): Promise<boolean>
    }
  }>)).default

  const password = 'P@ssw0rd!中文#2027'

  // 1. scrypt-kdf.kdf() -> our verifyScryptPassword() (default logN=15, r=8, p=1)
  const medusaBytes = await Scrypt.kdf(password, { ...DEFAULT_SCRYPT_CONFIG })
  const medusaHash = Buffer.from(medusaBytes).toString('base64')
  assert.equal(medusaHash.length, 128)
  assert.equal(isValidScryptEnvelope(medusaHash), true)
  assert.equal(await verifyScryptPassword(medusaHash, password), true)
  assert.equal(await verifyScryptPassword(medusaHash, password + 'x'), false)

  // 2. our hashScryptPassword() -> scrypt-kdf.verify() (default logN=15, r=8, p=1, maxmem=2**31-1)
  const nativeHash = await hashScryptPassword(password)
  assert.equal(nativeHash.length, 128)
  assert.equal(isValidScryptEnvelope(nativeHash), true)
  const raw = Buffer.from(nativeHash, 'base64')
  assert.equal(raw.length, 96)
  assert.equal(raw.subarray(0, 7).toString('ascii'), 'scrypt\0')
  assert.equal(raw.readUInt8(7), 15)
  assert.equal(raw.readUInt32BE(8), 8)
  assert.equal(raw.readUInt32BE(12), 1)
  assert.equal(await Scrypt.verify(nativeHash, password), true)
  assert.equal(await Scrypt.verify(raw, password), true)
  assert.equal(await Scrypt.verify(nativeHash, 'wrong-password'), false)
  assert.equal(await verifyScryptPassword(nativeHash, password), true)

  // 3. Corrupted checksum, wrong length, missing/null hashes return false via dummy verification
  const tamperedChecksum = Buffer.from(raw)
  tamperedChecksum[50] ^= 0xff
  const tamperedB64 = tamperedChecksum.toString('base64')
  assert.equal(isValidScryptEnvelope(tamperedB64), false)
  assert.equal(await verifyScryptPassword(tamperedB64, password), false)

  for (const invalid of [null, undefined, '', 'not-a-hash', '$2b$10$abcdef']) {
    assert.equal(isValidScryptEnvelope(invalid), false)
    assert.equal(await verifyScryptPassword(invalid, password), false)
  }

  // 4. Direct dummy scrypt verification always completes and returns false
  assert.equal(await verifyDummyScrypt(password), false)
})

test('HS256 JWT is 100% bidirectionally compatible with Medusa generateJwtToken & getAuthContextFromJwtToken', () => {
  const secret = 'step4a-jwt-interop-secret-key-32bytes!'
  const payload = {
    actor_id: 'cus_01J00000000000000000000001',
    actor_type: 'customer' as const,
    auth_identity_id: 'authid_01J00000000000000000000001',
    app_metadata: {
      customer_id: 'cus_01J00000000000000000000001',
      d4u_session_id: randomUUID(),
      d4u_family_id: randomUUID(),
      d4u_session_version: 2,
      d4u_account_access: true,
    },
    user_metadata: {},
    d4u_account_access: true,
    jti: randomUUID(),
  }

  // 1. Medusa generateJwtToken -> our verifyHs256Jwt & verifyCustomerBearerToken
  const medusaToken = generateJwtToken(payload, { secret, expiresIn: accessSeconds })
  const verifiedByUs = verifyHs256Jwt(medusaToken, secret)
  assert.ok(verifiedByUs)
  assert.equal(verifiedByUs.actor_id, payload.actor_id)
  assert.equal(verifiedByUs.actor_type, 'customer')
  assert.equal(verifiedByUs.auth_identity_id, payload.auth_identity_id)
  assert.deepEqual(verifiedByUs.app_metadata, payload.app_metadata)
  assert.deepEqual(verifiedByUs.user_metadata, {})
  assert.equal(verifiedByUs.d4u_account_access, true)
  assert.equal(verifiedByUs.jti, payload.jti)
  assert.equal('auth_provider' in verifiedByUs, false)
  assert.equal((verifiedByUs.exp as number) - (verifiedByUs.iat as number), accessSeconds)

  const bearerClaims = verifyCustomerBearerToken('Bearer ' + medusaToken, secret)
  assert.deepEqual(bearerClaims, verifiedByUs)

  // 2. Our signHs256Jwt -> Medusa getAuthContextFromJwtToken
  const nativeToken = signHs256Jwt(payload, secret, { expiresInSeconds: accessSeconds })
  const verifiedByMedusa = getAuthContextFromJwtToken(
    'Bearer ' + nativeToken,
    secret,
    ['bearer'],
    ['customer']
  )
  assert.ok(verifiedByMedusa)
  assert.equal(verifiedByMedusa.actor_id, payload.actor_id)
  assert.equal(verifiedByMedusa.actor_type, 'customer')
  assert.equal(verifiedByMedusa.auth_identity_id, payload.auth_identity_id)
  assert.deepEqual(verifiedByMedusa.app_metadata, payload.app_metadata)
  assert.equal((verifiedByMedusa as unknown as Record<string, unknown>).d4u_account_access, true)
  assert.equal((verifiedByMedusa as unknown as Record<string, unknown>).jti, payload.jti)
  assert.equal('auth_provider' in verifiedByMedusa, false)

  // 3. Security rejections: alg=none, alg=HS384, tampered signature, expired, nbf in future, wrong actor, unverified MFA
  const noneHeader = Buffer.from(JSON.stringify({ alg: 'none', typ: 'JWT' })).toString('base64url')
  const bodyB64 = Buffer.from(JSON.stringify({ ...payload, exp: Math.floor(Date.now() / 1000) + 900 })).toString('base64url')
  const noneSig = createHmac('sha256', secret).update(`${noneHeader}.${bodyB64}`).digest('base64url')
  assert.equal(verifyHs256Jwt(`${noneHeader}.${bodyB64}.`, secret), null)
  assert.equal(verifyHs256Jwt(`${noneHeader}.${bodyB64}.${noneSig}`, secret), null)

  const hs384Header = Buffer.from(JSON.stringify({ alg: 'HS384', typ: 'JWT' })).toString('base64url')
  const hs384Sig = createHmac('sha384', secret).update(`${hs384Header}.${bodyB64}`).digest('base64url')
  assert.equal(verifyHs256Jwt(`${hs384Header}.${bodyB64}.${hs384Sig}`, secret), null)

  const parts = nativeToken.split('.')
  const tamperedSig = parts[2].slice(0, -1) + (parts[2].endsWith('A') ? 'B' : 'A')
  assert.equal(verifyHs256Jwt(`${parts[0]}.${parts[1]}.${tamperedSig}`, secret), null)
  assert.equal(verifyHs256Jwt(nativeToken, 'wrong-secret'), null)
  assert.equal(verifyHs256Jwt('not.a.valid.jwt', secret), null)

  const expired = signHs256Jwt({ ...payload, iat: 1000, exp: 1100 }, secret)
  assert.equal(verifyHs256Jwt(expired, secret, { nowSeconds: 1100 }), null)
  assert.ok(verifyHs256Jwt(expired, secret, { nowSeconds: 1099 }))

  const notYetValid = signHs256Jwt({ ...payload, nbf: 5000, exp: 6000 }, secret)
  assert.equal(verifyHs256Jwt(notYetValid, secret, { nowSeconds: 4999 }), null)
  assert.ok(verifyHs256Jwt(notYetValid, secret, { nowSeconds: 5000 }))

  const staffToken = signHs256Jwt({ actor_id: 'user_1', actor_type: 'user' }, secret, { expiresInSeconds: 60 })
  assert.equal(verifyCustomerBearerToken('Bearer ' + staffToken, secret), null)

  const mfaPending = signHs256Jwt({ ...payload, mfa_enabled: true }, secret, { expiresInSeconds: 60 })
  assert.equal(verifyCustomerBearerToken('Bearer ' + mfaPending, secret), null)
  assert.ok(verifyCustomerBearerToken('Bearer ' + mfaPending, secret, { requireMfa: false }))
})

test('PG address default unique indexes and physical DELETE prevent 23505 collisions', async () => {
  const pg = new PGlite()
  try {
    await pg.exec(FULL_MEDUSA_MASTER_DDL)
    const native = pgAccount({ pool: pg, jwtSecret: 'addr-secret-32-chars-minimum-key!' })
    const customer = await native.ensure('addr-owner@example.com', 'Elena')
    assert.ok(customer.id.startsWith('cus_'))

    const addr1 = await native.createAddress(
      customer.id,
      accountInput.createAddress({
        first_name: 'Elena',
        last_name: 'Rossi',
        address_1: '725 Fifth Ave',
        city: 'New York',
        province: 'NY',
        postal_code: '10022',
        country_code: 'US',
        phone: '+1 310 555 2345',
      })
    )
    assert.ok(addr1.id.startsWith('cuaddr_'))
    assert.equal(addr1.country_code, 'US')
    assert.equal(addr1.is_default_shipping, true)
    assert.equal(addr1.is_default_billing, true)

    // Verify country_code is persisted lowercase in DB
    const raw1 = await pg.query<{ country_code: string }>(
      'SELECT country_code FROM public.customer_address WHERE id = $1',
      [addr1.id]
    )
    assert.equal(raw1.rows[0].country_code, 'us')

    // Second address requesting default shipping & billing atomically clears first without 23505
    const addr2 = await native.createAddress(
      customer.id,
      accountInput.createAddress({
        first_name: 'Elena',
        last_name: 'Rossi',
        address_1: '10 Downing Street',
        city: 'London',
        country_code: 'GB',
        phone: '+44 7911 123456',
        is_default_shipping: true,
        is_default_billing: true,
      })
    )
    assert.equal(addr2.country_code, 'GB')
    assert.equal(addr2.is_default_shipping, true)
    assert.equal(addr2.is_default_billing, true)

    // Promoting addr1 back to default shipping via updateAddress clears addr2 without 23505
    const updated1 = await native.updateAddress(
      customer.id,
      addr1.id,
      accountInput.updateAddress({ is_default_shipping: true })
    )
    assert.equal(updated1.is_default_shipping, true)
    const list = await native.addresses(customer.id)
    assert.equal(list.find(a => a.id === addr2.id)?.is_default_shipping, false)
    assert.equal(list.find(a => a.id === addr2.id)?.is_default_billing, true)

    // Deleting a default address must execute physical DELETE so new default does not collide on 23505
    await native.deleteAddress(customer.id, addr1.id)
    const afterDelete = await pg.query('SELECT * FROM public.customer_address WHERE id = $1', [addr1.id])
    assert.equal(afterDelete.rows.length, 0, 'deleteAddress must physically DELETE row')

    const addr3 = await native.createAddress(
      customer.id,
      accountInput.createAddress({
        first_name: 'Elena',
        last_name: 'Rossi',
        address_1: '1600 Amphitheatre Pkwy',
        city: 'Mountain View',
        province: 'CA',
        postal_code: '94043',
        country_code: 'US',
        phone: '+1 650 555 2345',
        is_default_shipping: true,
      })
    )
    assert.equal(addr3.is_default_shipping, true)
  } finally {
    await pg.close()
  }
})

test('PG provider_identity physical DELETE prevents 23505 on password reset/takeover', async () => {
  const pg = new PGlite()
  try {
    await pg.exec(FULL_MEDUSA_MASTER_DDL)
    const secret = 'pwd-secret-32-chars-minimum-key!!'
    const native = pgAccount({ pool: pg, jwtSecret: secret, hashConfig: { logN: 10, r: 8, p: 1 } })
    const customer = await native.ensure('reset-owner@example.com')

    await native.writePassword(customer.id, customer.email, 'FirstPass123')
    assert.equal(await native.hasPassword(customer.id, customer.email), true)
    await native.verifyPassword(customer.id, customer.email, 'FirstPass123')

    const firstProviders = await native.passwordProviders(customer.id)
    assert.equal(firstProviders.length, 1)
    assert.ok(firstProviders[0].id.startsWith('authprov_'))
    assert.ok(firstProviders[0].auth_identity_id.startsWith('authid_'))

    // Remove provider physically and re-write password for exact same email without hitting 23505
    await native.removePasswordProviders(firstProviders.map(p => p.id))
    const rawCount = await pg.query<{ c: string }>(
      'SELECT count(*)::text AS c FROM public.provider_identity WHERE entity_id = $1',
      [customer.email]
    )
    assert.equal(rawCount.rows[0].c, '0', 'removePasswordProviders must physically DELETE rows')

    await native.writePassword(customer.id, customer.email, 'SecondPass456')
    const secondProviders = await native.passwordProviders(customer.id)
    assert.equal(secondProviders.length, 1)
    assert.notEqual(secondProviders[0].auth_identity_id, firstProviders[0].auth_identity_id)
    await native.verifyPassword(customer.id, customer.email, 'SecondPass456')

    // Unfinished signup (empty app_metadata) is physically deleted and replaced on writePassword
    const takeoverEmail = 'takeover@example.com'
    const takeoverCustomer = await native.ensure(takeoverEmail)
    await pg.query(
      `INSERT INTO public.auth_identity (id, app_metadata) VALUES ('authid_orphan', '{}'::jsonb)`
    )
    await pg.query(
      `INSERT INTO public.provider_identity (id, entity_id, provider, auth_identity_id, provider_metadata)
       VALUES ('authprov_orphan', $1, 'customer-emailpass', 'authid_orphan', '{}'::jsonb)`,
      [takeoverEmail]
    )
    await native.writePassword(takeoverCustomer.id, takeoverEmail, 'TakeoverPass789')
    await native.verifyPassword(takeoverCustomer.id, takeoverEmail, 'TakeoverPass789')
    const orphanLeft = await pg.query(`SELECT 1 FROM public.provider_identity WHERE id = 'authprov_orphan'`)
    assert.equal(orphanLeft.rows.length, 0)

    // Foreign bound identity triggers 409 IDENTITY_CONFLICT
    const conflictEmail = 'conflict@example.com'
    const conflictCustomer = await native.ensure(conflictEmail)
    await pg.query(
      `INSERT INTO public.auth_identity (id, app_metadata) VALUES ('authid_foreign', '{"customer_id":"cus_other"}'::jsonb)`
    )
    await pg.query(
      `INSERT INTO public.provider_identity (id, entity_id, provider, auth_identity_id, provider_metadata)
       VALUES ('authprov_foreign', $1, 'customer-emailpass', 'authid_foreign', '{}'::jsonb)`,
      [conflictEmail]
    )
    await assert.rejects(
      () => native.writePassword(conflictCustomer.id, conflictEmail, 'ConflictPass123'),
      { status: 409, code: 'IDENTITY_CONFLICT' }
    )

    // Issue JWT via pgAccount and verify claims + Medusa interoperability
    const token = await native.jwt(customer.id, {
      d4u_session_id: randomUUID(),
      d4u_family_id: randomUUID(),
      d4u_session_version: 1,
    })
    const verified = getAuthContextFromJwtToken('Bearer ' + token, secret, ['bearer'], ['customer'])
    assert.ok(verified)
    assert.equal(verified.actor_id, customer.id)
    assert.equal('auth_provider' in verified, false)
  } finally {
    await pg.close()
  }
})

test('resolveOrEnsureCustomerPg handles case-insensitive email, 23505 race retry, and ambiguous 422', async () => {
  const pg = new PGlite()
  try {
    await pg.exec(FULL_MEDUSA_MASTER_DDL)

    // Creates guest customer with cus_ ULID and lowercase email
    const created = await resolveOrEnsureCustomerPg(pg, { customer_email: '  Alice@Example.COM  ' })
    assert.ok(created.id.startsWith('cus_'))
    assert.equal(created.email, 'alice@example.com')

    // Case-insensitive lookup finds same customer
    const found = await customerByEmailPg(pg, 'ALICE@example.com')
    assert.equal(found?.id, created.id)

    // Mismatched customer_id + email rejects 422
    await assert.rejects(
      () => resolveOrEnsureCustomerPg(pg, { customer_id: created.id, customer_email: 'other@example.com' }),
      { httpStatus: 422, code: 'INVALID_ANCHOR_OR_CUSTOMER' }
    )

    // Ambiguous email (mixed-case duplicates in DB) throws AmbiguousCustomerEmail (422)
    await pg.query(
      `INSERT INTO public.customer (id, email, has_account) VALUES ('cus_dup_upper', 'Alice@Example.COM', false)`
    )
    await assert.rejects(
      () => resolveOrEnsureCustomerPg(pg, { customer_email: 'alice@example.com' }),
      (err: unknown) => err instanceof AmbiguousCustomerEmail && err.httpStatus === 422
    )

    // Simulated 23505 race on INSERT retries lookup and succeeds
    let insertAttempted = false
    const racedDb: PgQueryable = {
      async query(text: string, values?: unknown[]) {
        if (/^\s*INSERT INTO public\.customer/i.test(text) && !insertAttempted) {
          insertAttempted = true
          // Simulate concurrent writer inserting the row first
          await pg.query(
            `INSERT INTO public.customer (id, email, has_account) VALUES ('cus_raced_winner', 'race@example.com', false)`
          )
          throw Object.assign(new Error('duplicate key value violates unique constraint'), { code: '23505' })
        }
        return pg.query(text, values) as any
      },
    }
    const raced = await resolveOrEnsureCustomerPg(racedDb, { customer_email: 'race@example.com' })
    assert.equal(insertAttempted, true)
    assert.equal(raced.id, 'cus_raced_winner')
    assert.equal(raced.email, 'race@example.com')
  } finally {
    await pg.close()
  }
})

test('staff-iam pure PG login creates/updates public."user" and handles ON CONFLICT marker recheck', async t => {
  const prevEnv = { ...process.env }
  const dbUrl = 'postgres://step4a-staff-iam.invalid/test'
  const pg = new PGlite()
  t.after(async () => {
    process.env = prevEnv
    await pg.close()
  })

  await pg.exec(`
    CREATE TABLE public."user" (
      id text PRIMARY KEY,
      first_name text NULL,
      last_name text NULL,
      email text NOT NULL,
      avatar_url text NULL,
      metadata jsonb NULL,
      created_at timestamptz NOT NULL DEFAULT now(),
      updated_at timestamptz NOT NULL DEFAULT now(),
      deleted_at timestamptz NULL
    );
  `)
  for (const Migration of [
    Migration20261214150000,
    Migration20261214210000,
    Migration20261216210000,
    Migration20261220180000,
  ]) {
    const m = new Migration(null!, null!)
    await m.up()
    for (const sql of m.getQueries()) await pg.query(String(sql))
  }

  const env = {
    STAFF_IAM_ENABLED: 'true',
    IAM_CLIENT_ID: 'client-step4a',
    IAM_CLIENT_SECRET: 'secret-step4a',
    IAM_SCOPES: 'openid profile',
    IAM_ISSUER: 'https://iam.step4a.test/auth',
    IAM_RESOURCE: 'https://store.step4a.test/resource',
    IAM_INTERNAL_RESOURCE: 'https://iam.step4a.test/internal',
    IAM_REDIRECT_URI: 'https://store.step4a.test/auth/staff/iam/callback',
    STAFF_IAM_TOKEN_ENCRYPTION_KEY: 'b'.repeat(64),
    STAFF_IAM_UPSTREAM_APP_ID: 'app-step4a',
    DATABASE_URL: dbUrl,
  }
  Object.assign(process.env, env)
  const config = iamConfig(env)

  await pg.exec(`
    INSERT INTO d4u_staff_directory_state(upstream_provider, upstream_app_id, directory_fresh, last_trusted_at)
    VALUES ('feishu', 'app-step4a', true, now());
    INSERT INTO d4u_staff_directory_employee(upstream_provider, upstream_app_id, open_id, name, listed)
    VALUES
      ('feishu', 'app-step4a', 'open-1', 'Alice Staff', true),
      ('feishu', 'app-step4a', 'open-conflict', 'Bad Marker', true);
    INSERT INTO d4u_staff_direct_grant(upstream_provider, upstream_app_id, open_id, is_super_admin)
    VALUES
      ('feishu', 'app-step4a', 'open-1', true),
      ('feishu', 'app-step4a', 'open-conflict', true);
  `)

  const pool = database(dbUrl)
  const query = pg.query.bind(pg)
  t.mock.method(pool, 'query', query)
  t.mock.method(pool, 'connect', async () => ({ query, release() {} }))

  // 1. Login without scope creates public."user" with deterministic ID & marker
  const sid1 = await staffIamLogin(
    config,
    {
      subject: 'sub-1',
      sessionId: randomUUID(),
      clientId: config.clientId,
      scopes: ['openid'],
      expiresAt: new Date(Date.now() + 3600_000).toISOString(),
      user: { name: 'Alice V1', image: 'https://cdn.step4a.test/v1.png', email: null },
      upstreamIdentity: { provider: 'feishu', subject: 'open-1' },
    },
    { access_token: 'unused', expires_in: 3600 }
  )
  assert.ok(sid1)
  const expectedKey = sha256(JSON.stringify([config.issuer, 'feishu', config.appId, 'open-1']))
  const expectedId = 'user_iam_' + expectedKey
  const user1 = (await pg.query<{ id: string; first_name: string; avatar_url: string; metadata: { staff_iam: string } }>(
    'SELECT id, first_name, avatar_url, metadata FROM public."user" WHERE id = $1',
    [expectedId]
  )).rows[0]
  assert.equal(user1.id, expectedId)
  assert.equal(user1.first_name, 'Alice V1')
  assert.equal(user1.avatar_url, 'https://cdn.step4a.test/v1.png')
  assert.equal(user1.metadata.staff_iam, expectedKey)

  // 2. Subsequent login updates first_name & avatar_url cleanly in public."user"
  const sid2 = await staffIamLogin(
    config,
    {
      subject: 'sub-1',
      sessionId: randomUUID(),
      clientId: config.clientId,
      scopes: ['openid'],
      expiresAt: new Date(Date.now() + 3600_000).toISOString(),
      user: { name: 'Alice V2', image: 'https://cdn.step4a.test/v2.png', email: null },
      upstreamIdentity: { provider: 'feishu', subject: 'open-1' },
    },
    { access_token: 'unused', expires_in: 3600 }
  )
  assert.ok(sid2)
  const user2 = (await pg.query<{ first_name: string; avatar_url: string }>(
    'SELECT first_name, avatar_url FROM public."user" WHERE id = $1',
    [expectedId]
  )).rows[0]
  assert.equal(user2.first_name, 'Alice V2')
  assert.equal(user2.avatar_url, 'https://cdn.step4a.test/v2.png')

  // 3. Pre-existing conflicting row with wrong marker is denied
  const conflictKey = sha256(JSON.stringify([config.issuer, 'feishu', config.appId, 'open-conflict']))
  await pg.query(
    `INSERT INTO public."user" (id, email, first_name, metadata)
     VALUES ($1, 'tampered@staff.invalid', 'Tampered', '{"staff_iam":"wrong-marker"}'::jsonb)`,
    ['user_iam_' + conflictKey]
  )
  const denied = await staffIamLogin(
    config,
    {
      subject: 'sub-conflict',
      sessionId: randomUUID(),
      clientId: config.clientId,
      scopes: ['openid'],
      expiresAt: new Date(Date.now() + 3600_000).toISOString(),
      user: { name: 'Conflict', image: null, email: null },
      upstreamIdentity: { provider: 'feishu', subject: 'open-conflict' },
    },
    { access_token: 'unused', expires_in: 3600 }
  )
  assert.equal(denied, null)
})

test('woo-mobile pure PG credential verification enforces scrypt + auth_mfa_factor without req.scope', async t => {
  const prevEnv = { ...process.env }
  const dbUrl = 'postgres://step4a-woo-mobile.invalid/test'
  const pg = new PGlite()
  t.after(async () => {
    process.env = prevEnv
    await pg.close()
  })

  await pg.exec(FULL_MEDUSA_MASTER_DDL)
  await pg.exec(`
    CREATE TABLE public."user" (
      id text PRIMARY KEY,
      email text NOT NULL,
      first_name text NULL,
      last_name text NULL,
      deleted_at timestamptz NULL
    );
    CREATE TABLE public.d4u_content_record (
      id text PRIMARY KEY,
      key text NOT NULL,
      payload jsonb NOT NULL,
      deleted_at timestamptz NULL
    );
    INSERT INTO public."user" (id, email, first_name, last_name)
    VALUES ('staff_woo_1', 'woo-admin@example.com', 'Woo', 'Admin');
    INSERT INTO public.d4u_content_record (id, key, payload)
    VALUES ('grant_woo_1', 'staff:staff_woo_1', '{"enabled":true,"pages":["orders","invoices"],"create_invoices":true}'::jsonb);
    INSERT INTO public.auth_identity (id, app_metadata)
    VALUES ('authid_woo_1', '{"user_id":"staff_woo_1"}'::jsonb);
  `)

  const pwd = 'WooMobilePassword!2027'
  const hash = await hashScryptPassword(pwd, { logN: 10, r: 8, p: 1 })
  await pg.query(
    `INSERT INTO public.provider_identity (id, entity_id, provider, auth_identity_id, provider_metadata)
     VALUES ('authprov_woo_1', 'woo-admin@example.com', 'emailpass', 'authid_woo_1', $1::jsonb)`,
    [JSON.stringify({ password: hash })]
  )

  Object.assign(process.env, {
    DATABASE_URL: dbUrl,
    WOO_MOBILE_ENABLED: 'true',
    STOREFRONT_URL: 'https://shop.step4a.test',
    STAFF_ACCESS_ENABLED: 'true',
    STAFF_IAM_ENABLED: 'false',
    STAFF_PASSWORD_LOGIN_ENABLED: 'true',
    COOKIE_SECRET: 'c'.repeat(40),
  })
  const pool = database(dbUrl)
  t.mock.method(pool, 'query', pg.query.bind(pg))

  // Direct verifyEmailpassCredentials checks
  const ok = await verifyEmailpassCredentials(pg, 'emailpass', 'woo-admin@example.com', pwd, { checkMfa: true })
  assert.equal(ok.success, true)
  assert.equal(ok.authIdentity?.app_metadata?.user_id, 'staff_woo_1')

  const badPwd = await verifyEmailpassCredentials(pg, 'emailpass', 'woo-admin@example.com', 'wrong', { checkMfa: true })
  assert.equal(badPwd.success, false)

  const missingEmail = await verifyEmailpassCredentials(pg, 'emailpass', 'nobody@example.com', pwd, { checkMfa: true })
  assert.equal(missingEmail.success, false)

  // wooMobileLogin succeeds with NO req.scope at all!
  const staff = await wooMobileLogin({
    headers: { origin: 'https://shop.step4a.test' },
    body: { log: 'WOO-ADMIN@example.com', pwd },
  } as any)
  assert.equal(staff.id, 'staff_woo_1')

  // Enabled MFA factor in public.auth_mfa_factor blocks wooMobileLogin with 401 rest_not_logged_in
  await pg.query(
    `INSERT INTO public.auth_mfa_factor (id, auth_identity_id, provider, status)
     VALUES ('mfa_woo_1', 'authid_woo_1', 'totp', 'enabled')`
  )
  await assert.rejects(
    () =>
      wooMobileLogin({
        headers: { origin: 'https://shop.step4a.test' },
        body: { log: 'woo-admin@example.com', pwd },
      } as any),
    { status: 401, code: 'rest_not_logged_in' }
  )

  // Soft-deleted MFA factor does not block login
  await pg.query(`UPDATE public.auth_mfa_factor SET deleted_at = now() WHERE id = 'mfa_woo_1'`)
  const unblocked = await wooMobileLogin({
    headers: { origin: 'https://shop.step4a.test' },
    body: { log: 'woo-admin@example.com', pwd },
  } as any)
  assert.equal(unblocked.id, 'staff_woo_1')
})

test('accounts() and accountEndpoint work without req.scope (ready for Step 4B Fastify)', async t => {
  const prevEnv = { ...process.env }
  t.after(() => {
    process.env = prevEnv
  })
  process.env.DATABASE_URL = 'postgres://step4a-no-scope.invalid/test'
  process.env.JWT_SECRET = 'step4a-no-scope-jwt-secret-key-32bytes'
  delete process.env.CUSTOMER_AUTH_OTP_SECRET

  // accounts() without scope initializes cleanly from process.env.JWT_SECRET + sharedPool()
  const svc = accounts()
  assert.equal(typeof svc.checkAccess, 'function')
  assert.equal(typeof svc.profile, 'function')

  // accountEndpoint safely degrades logger to console.error when req.scope is absent
  const errorMock = t.mock.method(console, 'error', () => {})
  const handler = accountEndpoint(async () => {
    throw new Error('simulated failure')
  })
  let statusCode = 0
  let body: unknown
  const res = {
    status(n: number) {
      statusCode = n
      return this
    },
    json(v: unknown) {
      body = v
      return this
    },
  }
  await handler({} as any, res as any)
  assert.equal(statusCode, 500)
  assert.deepEqual(body, { code: 'ACCOUNT_UNAVAILABLE' })
  assert.equal(errorMock.mock.callCount(), 1)
})

test('Static zero-hit gate: zero legacy Medusa auth/customer/user module references in production src', () => {
  const srcRoot = resolve(__dirname, '../src')
  const forbiddenPatterns: Array<{ name: string; re: RegExp }> = [
    { name: 'Modules.AUTH', re: /\bModules\.AUTH\b/ },
    { name: 'Modules.CUSTOMER', re: /\bModules\.CUSTOMER\b/ },
    { name: 'Modules.USER', re: /\bModules\.USER\b/ },
    { name: 'createCustomerAddressesWorkflow', re: /\bcreateCustomerAddressesWorkflow\b/ },
    { name: 'updateCustomerAddressesWorkflow', re: /\bupdateCustomerAddressesWorkflow\b/ },
    { name: 'generateJwtToken', re: /\bgenerateJwtToken\b/ },
  ]

  const excludedPrefixes = [
    'modules/customer-emailpass/',
    'modules/wordpress-auth/',
    'modules/feishu-auth/',
    'scripts/',
  ]

  const hits: string[] = []
  const authLibMedusaImports: string[] = []

  function walk(dir: string) {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const fullPath = join(dir, entry.name)
      if (entry.isDirectory()) {
        if (entry.name === '__tests__' || entry.name === 'migrations') continue
        walk(fullPath)
        continue
      }
      if (!/\.(ts|tsx|js|mjs|cjs)$/.test(entry.name)) continue
      const rel = relative(srcRoot, fullPath).replace(/\\/g, '/')
      if (excludedPrefixes.some(prefix => rel.startsWith(prefix))) continue
      const content = readFileSync(fullPath, 'utf8')
      for (const { name, re } of forbiddenPatterns) {
        if (re.test(content)) {
          hits.push(`${rel}: ${name}`)
        }
      }
      if (rel.startsWith('lib/auth/') && /@medusajs\//.test(content)) {
        authLibMedusaImports.push(rel)
      }
    }
  }

  walk(srcRoot)
  assert.deepEqual(hits, [], `Unexpected legacy Medusa auth/customer/user references: ${hits.join(', ')}`)
  assert.deepEqual(
    authLibMedusaImports,
    [],
    `src/lib/auth must have zero @medusajs/* imports: ${authLibMedusaImports.join(', ')}`
  )
})
