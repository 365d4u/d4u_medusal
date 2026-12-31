import { randomBytes } from 'node:crypto'
import type { Connection } from '../customization/store'
import { accountEmail, type AdminCustomerIdentity } from '../../shared/contracts'
import { emailLocalPart } from './customer-name'
import { hasCustomerMaster, resolveRootCustomer } from './customer-root'
import { AccountError } from './errors'
import { mailboxWhitespace } from './flow-customer-candidates'

export const websiteCusIssuanceEnabled = () => process.env.WEBSITE_CUS_ISSUANCE_ENABLED === 'true'

const sequence = 'public.d4u_customer_no_seq'
const sequenceLock = "hashtextextended('d4u:customer-no',0)"
const cid = () => 'CID_' + randomBytes(16).toString('hex').toUpperCase()
function conflict(code: string): never {
  throw new AccountError(409, code)
}

// setval is not transactional. Exclude nextval until the high water mark has
// been read under the lock. The unused sequence represents zero, not one.
export async function syncCustomerNoSequence(db: Connection) {
  const {
    rows: [row],
  } = await db.query(`WITH guard AS MATERIALIZED (
      SELECT pg_advisory_xact_lock(${sequenceLock})
    ), high AS MATERIALIZED (
      SELECT coalesce(pg_sequence_last_value('${sequence}'),0) AS current_no,
        (SELECT max(substring(no from 4)::bigint) FROM (
          SELECT customer_no AS no FROM public.d4u_customer_profile
          UNION ALL SELECT flow_cus_id FROM public.d4u_flow_customer_staging
        ) numbers WHERE no ~ '^CUS[0-9]+$') AS historical FROM guard
    ) SELECT CASE WHEN historical>current_no THEN setval('${sequence}',historical,true)
      ELSE current_no END AS last_no FROM high`)
  return String(row.last_no)
}

export async function allocateNextCustomerNo(db: Connection) {
  if (!websiteCusIssuanceEnabled()) conflict('CUS_ISSUANCE_MANAGED_BY_FLOW')
  // A login can precede the CLI after deployment. Bootstrap from both tables.
  if (!(await db.query(`SELECT is_called FROM ${sequence}`)).rows[0].is_called) {
    await syncCustomerNoSequence(db)
  }
  for (;;) {
    const {
      rows: [row],
    } = await db.query(`SELECT nextval('${sequence}')::text AS n
      FROM pg_advisory_xact_lock_shared(${sequenceLock})`)
    const no = 'CUS' + row.n.padStart(4, '0')
    if (
      !(
        await db.query(
          `SELECT 1 FROM public.d4u_customer_profile WHERE customer_no=$1
      UNION ALL SELECT 1 FROM public.d4u_flow_customer_staging WHERE flow_cus_id=$1`,
          [no],
        )
      ).rows.length
    ) {
      return no
    }
  }
}

async function lockAccount(db: Connection, key: string) {
  await db.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))', ['d4u-account:' + key])
}

async function owners(db: Connection, email: string) {
  return (
    await db.query<{ id: string; has_account: boolean }>(
      `SELECT id,has_account FROM public.customer
    WHERE deleted_at IS NULL AND lower(btrim(email,$2))=$1 ORDER BY id`,
      [email, mailboxWhitespace],
    )
  ).rows
}

export type WebsiteCustomer = {
  email: string
  medusa_customer_id: string
  verified?: boolean
  display_name?: string | null
}

// Called inside the same transaction as session issuance. A negative decision
// prevents order authorization, without locking the user out of unrelated data.
export async function ensureWebsiteCustomerProfile(db: Connection, input: WebsiteCustomer) {
  if (!(await hasCustomerMaster(db))) return null
  const email = accountEmail(input.email),
    id = input.medusa_customer_id
  // The login path holds the customer lock already. Other callers (backfill)
  // take the same lock before checking for an existing attachment.
  await lockAccount(db, 'customer:' + id)
  const native = await owners(db, email)
  if (native.length !== 1 || native[0].id !== id || !native[0].has_account) return null
  const { rows } = await db.query<AdminCustomerIdentity>(
    `SELECT * FROM public.d4u_customer_identity
    WHERE email_normalized=$1 OR medusa_customer_id=$2`,
    [email, id],
  )
  if (rows.length) {
    const identity = rows.find((i) => i.status === 'active' && i.email_normalized === email)
    if (
      !identity ||
      rows.some(
        (i) =>
          i.medusa_customer_id === id &&
          i.id !== identity.id &&
          (i.status !== 'revoked' || i.email_normalized !== email),
      )
    ) {
      return null
    }
    const root = await resolveRootCustomer(db, { email, medusa_customer_id: id })
    if (
      !root ||
      (
        await db.query(
          `SELECT 1 FROM public.d4u_customer_profile
      WHERE primary_medusa_customer_id=$1 AND NOT customer_no=ANY($2) LIMIT 1`,
          [id, root.all_customer_nos],
        )
      ).rows.length
    ) {
      return null
    }
    const missingPrimary =
      !identity.is_primary &&
      !(
        await db.query(
          `SELECT 1 FROM public.d4u_customer_identity
      WHERE customer_no=$1 AND status='active' AND is_primary`,
          [identity.customer_no],
        )
      ).rows.length
    if (!identity.medusa_customer_id || (input.verified && !identity.verified_at) || missingPrimary) {
      const {
        rows: [linked],
      } = await db.query(
        `UPDATE public.d4u_customer_identity i SET medusa_customer_id=$2,
        is_primary=is_primary OR NOT EXISTS (SELECT 1 FROM public.d4u_customer_identity other
          WHERE other.customer_no=i.customer_no AND other.is_primary AND other.status='active'),
        verified_at=CASE WHEN $3 THEN coalesce(verified_at,now()) ELSE verified_at END,updated_at=now()
        WHERE id=$1 AND status='active' AND (medusa_customer_id IS NULL OR medusa_customer_id=$2)
        RETURNING is_primary`,
        [identity.id, id, !!input.verified],
      )
      if (!linked) return null
      if (linked.is_primary && identity.customer_no === root.root_customer_no) {
        await db.query(
          `UPDATE public.d4u_customer_profile SET primary_medusa_customer_id=$2,
          updated_at=now(),version=version+1 WHERE customer_no=$1 AND primary_medusa_customer_id IS DISTINCT FROM $2`,
          [root.root_customer_no, id],
        )
      }
    }
    return root.root_customer_no
  }
  if (!websiteCusIssuanceEnabled()) return null
  // Never split out an owner or override a denial while the legacy batch is pending.
  if (
    (
      await db.query(
        `SELECT 1 FROM public.d4u_flow_customer_email
    WHERE email_normalized=$1 OR linked_customer_id=$2
    UNION ALL SELECT 1 FROM public.d4u_flow_order_staging
    WHERE flow_email_normalized=$1 AND audit_bucket='C1_MULTI_CUS' LIMIT 1`,
        [email, id],
      )
    ).rows.length
  ) {
    return null
  }
  const no = await allocateNextCustomerNo(db)
  await db.query(
    `INSERT INTO public.d4u_customer_profile(customer_no,primary_medusa_customer_id,display_name)
    VALUES($1,$2,$3)`,
    [no, id, input.display_name?.trim() || emailLocalPart(email)],
  )
  await db.query(
    `INSERT INTO public.d4u_customer_identity
    (id,customer_no,email_normalized,medusa_customer_id,is_primary,verified_at)
    VALUES($1,$2,$3,$4,true,CASE WHEN $5 THEN now() END)`,
    [cid(), no, email, id, !!input.verified],
  )
  return no
}
