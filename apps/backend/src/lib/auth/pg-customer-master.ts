import { assertNonEmptyString, isSimpleEmail } from '../../shared/contracts'
import { CustomizationError } from '../../modules/customization/store'
import { entityId } from './ulid'

export interface PgQueryable {
  query<T extends Record<string, any> = Record<string, any>>(
    text: string,
    values?: unknown[]
  ): Promise<{ rows: T[] }>
}

export interface CustomerMasterInput {
  customer_id?: string
  customer_email?: string
}

export interface PgCustomerRecord {
  id: string
  email: string
  has_account: boolean
  company_name?: string | null
  first_name?: string | null
  last_name?: string | null
  phone?: string | null
  metadata?: Record<string, unknown> | null
  created_by?: string | null
  created_at?: Date | string
  updated_at?: Date | string
  deleted_at?: Date | string | null
}

function invalid(message: string): never {
  throw new CustomizationError(422, 'INVALID_ANCHOR_OR_CUSTOMER', message)
}

export class AmbiguousCustomerEmail extends CustomizationError {
  constructor() {
    super(422, 'INVALID_ANCHOR_OR_CUSTOMER', 'Select a customer ID for this email')
  }
}

export async function customerByEmailPg(
  db: PgQueryable,
  email: string
): Promise<PgCustomerRecord | undefined> {
  const normalized = email.trim().toLowerCase()
  const { rows } = await db.query<PgCustomerRecord>(
    `SELECT * FROM public.customer WHERE lower(btrim(email)) = $1 AND deleted_at IS NULL`,
    [normalized]
  )
  const members = rows.filter(c => c.has_account)
  const candidates = members.length ? members : rows
  if (candidates.length > 1) throw new AmbiguousCustomerEmail()
  return candidates[0]
}

export async function resolveOrEnsureCustomerPg(
  db: PgQueryable,
  input: CustomerMasterInput
): Promise<{ id: string; email: string }> {
  if (input.customer_id !== undefined) assertNonEmptyString(input.customer_id, 'customer_id')
  if (input.customer_email !== undefined && !isSimpleEmail(input.customer_email)) {
    invalid('Invalid customer email')
  }
  const email = input.customer_email?.trim().toLowerCase()
  if (!input.customer_id && !email) invalid('A valid customer email is required')

  const find = async (): Promise<PgCustomerRecord | undefined> => {
    if (!input.customer_id) return customerByEmailPg(db, email!)
    const { rows } = await db.query<PgCustomerRecord>(
      `SELECT * FROM public.customer WHERE id = $1 AND deleted_at IS NULL LIMIT 1`,
      [input.customer_id]
    )
    return rows[0]
  }

  let customer = await find()
  if (
    input.customer_id &&
    (!customer || (email && customer.email?.trim().toLowerCase() !== email))
  ) {
    invalid('Customer identity mismatch')
  }

  if (!customer) {
    try {
      const id = entityId('cus')
      const { rows } = await db.query<PgCustomerRecord>(
        `INSERT INTO public.customer (id, email, has_account)
         VALUES ($1, $2, false)
         RETURNING *`,
        [id, email!]
      )
      customer = rows[0]
    } catch (error) {
      const pgCode = (error as { code?: unknown } | null)?.code
      if (pgCode === '23505') {
        customer = await find()
        if (!customer) throw error
      } else {
        throw error
      }
    }
  }

  return { id: customer.id, email: customer.email }
}
