import { randomInt, randomUUID } from 'node:crypto'
import type { MedusaContainer } from '@medusajs/framework/types'
import { Modules } from '@medusajs/framework/utils'
import { ordinaryOrderSql } from '../../lib/custom-native-order'
import { database, sha256 } from '../../modules/payment-shared/security'
import { createInvoice } from '../../lib/invoices'
import { localDate, orderBase, positiveId, wooError, wpDate } from '../../lib/woocommerce-contract'
import { WooRepository } from '../../lib/woocommerce-repository'
import { MobileAmount, parseMobileAmount } from './order-input'

// These client-visible draft identifiers fit a Swift Int64 and an exact JS integer,
// and do not consume or overlap Medusa's PostgreSQL serial order numbers.
const draftBase = 4_000_000_000_000_000
const prefix = 'woo-mobile-order:'
const notFound = () => wooError('woocommerce_rest_shop_order_invalid_id', 'Invalid order ID.', 404)
const conflict = () => wooError('woocommerce_mobile_order_conflict', 'This invoice has already been submitted with different details.', 409)
type Form = {
  actor: string, draftId: number, requestId: string, original: string, status: string,
  amount: MobileAmount, phase: 'draft' | 'issuing' | 'issued', number?: number, lastUpdate?: string
}
type Row = {id: string, payload: Form, created_at: Date, updated_at: Date, deleted_at?: Date | null}

function inputHash(body: unknown) {
  function canonical(value: unknown, depth = 0): unknown {
    if (depth > 8) throw wooError('rest_invalid_param', 'Order data is too deeply nested.')
    if (Array.isArray(value)) return value.map(item => canonical(item, depth + 1))
    if (!value || typeof value !== 'object') return value
    return Object.fromEntries(Object.keys(value).sort().map(key => [key, canonical(value[key], depth + 1)]))
  }
  return sha256(JSON.stringify(canonical(body)))
}

function draftOrder(row: Row) {
  const {draftId, amount, status} = row.payload
  const zone = process.env.WOO_COMPAT_TIMEZONE || 'UTC'
  const fees = amount.fees.map(fee => ({...fee, tax_class: '', total_tax: '0.00', taxes: [], meta_data: []}))
  const order = orderBase(draftId)
  return {...order, status, created_via: 'rest-api', currency_symbol: '$', is_editable: true,
    billing: {...order.billing, email: amount.email}, customer_note: amount.note, fee_lines: fees,
    total: (fees.reduce((sum, row) => sum + Math.round(Number(row.total) * 100), 0) / 100).toFixed(2),
    date_created: localDate(row.created_at, zone), date_created_gmt: wpDate(row.created_at),
    date_modified: localDate(row.updated_at, zone), date_modified_gmt: wpDate(row.updated_at), payment_url: null}
}

export class WooMobileOrders {
  constructor(private scope: MedusaContainer, private pool: any = database(process.env.DATABASE_URL!),
    private issue = createInvoice, private read = (number: string, actor: string) => new WooRepository(scope).detail(number, actor)) {}

  private async save(row: Row) {
    const result = await this.pool.query('UPDATE d4u_content_record SET payload=$2, updated_at=now() WHERE id=$1 AND deleted_at IS NULL RETURNING updated_at', [row.id, JSON.stringify(row.payload)])
    row.updated_at = result.rows[0].updated_at
  }

  private async checkTax(amount: MobileAmount) {
    if (!amount.fees.some(fee => fee.tax_status === 'taxable')) return
    // iOS flags new custom amounts as taxable by default. The store's invoice
    // checkout fixes the gross price. Reject rather than omit a configured tax.
    const {rows} = await this.pool.query(`SELECT r.automatic_taxes FROM region r JOIN d4u_content_record store
      ON store.key='store' AND store.payload->>'region_id'=r.id AND store.deleted_at IS NULL WHERE r.deleted_at IS NULL`)
    if (rows[0]?.automatic_taxes !== false) throw wooError('woocommerce_mobile_tax_unsupported','Select a non-taxable custom amount for this store.')
  }

  private async issueOrRead(row: Row) {
    const form = row.payload
    if (form.phase === 'draft') return draftOrder(row)
    if (!form.number) {
      const {fees, email, note} = form.amount
      const invoice = await this.issue(this.scope, {items: fees.map(fee => ({title: fee.name, unit_price: fee.total, quantity: 1})), email, note},
        form.actor, form.requestId, {suppressEmail: true, metadata: {
          woo_mobile_staff_id: form.actor, woo_mobile_draft_id: String(form.draftId), woo_mobile_fees: fees, _wc_order_attribution_source_type: 'mobile_app'
        }})
      form.number = Number(invoice.display_id)
      form.phase = 'issued'
      await this.save(row)
    }
    return (await this.read(String(form.number), form.actor)).order
  }

  private lock<T>(id: string, operation: () => Promise<T>): Promise<T> {
    return this.scope.resolve(Modules.LOCKING).execute('woo-mobile-order:' + id, operation, {timeout: 45})
  }

  async create(actor: string, body: unknown, key?: unknown) {
    const {status = 'pending', amount} = parseMobileAmount(body)
    if (status === 'pending' && !amount.fees.length) throw wooError('rest_invalid_param','Add a named custom amount before creating an invoice.')
    if (key !== undefined && (typeof key !== 'string' || key.length < 1 || key.length > 200)) throw wooError('rest_invalid_param','Invalid idempotency key.')
    const id = 'wmo_' + sha256(JSON.stringify([actor,key ?? randomUUID()]))
    const original = inputHash(body)
    return this.lock(id, async () => {
      let row: Row | undefined = (await this.pool.query('SELECT id,payload,created_at,updated_at,deleted_at FROM d4u_content_record WHERE id=$1',[id])).rows[0]
      // A delayed retry of the original draft creation must not recreate a discarded form.
      if (row?.deleted_at) throw notFound()
      if (row && row.payload.original !== original) throw conflict()
      if (!row) {
        await this.checkTax(amount)
        const draftId = draftBase + randomInt(0, 2 ** 47)
        const form: Form = {actor, draftId, requestId: randomUUID(), original, amount, status, phase: status === 'pending' ? 'issuing' : 'draft'}
        const saved = await this.pool.query(`INSERT INTO d4u_content_record(id,key,payload,created_at,updated_at) VALUES($1,$2,$3,now(),now())
          RETURNING id,payload,created_at,updated_at`, [id, prefix + draftId, JSON.stringify(form)])
        row = saved.rows[0] as Row
      }
      return this.issueOrRead(row)
    })
  }

  private async lookup(actor: string, number: string): Promise<Row | undefined> {
    if (!positiveId(number)) return
    let key = prefix + number
    if (Number(number) < draftBase) {
      if (Number(number) > 2147483647) return
      const real = await this.pool.query(`SELECT metadata->>'woo_mobile_draft_id' AS draft_id FROM "order" o
        WHERE ${ordinaryOrderSql} AND o.display_id=$1 AND metadata->>'woo_mobile_staff_id'=$2 AND deleted_at IS NULL`, [number, actor])
      if (!real.rows[0]?.draft_id) return
      key = prefix + real.rows[0].draft_id
    }
    return (await this.pool.query(`SELECT id,payload,created_at,updated_at FROM d4u_content_record
      WHERE key=$1 AND payload->>'actor'=$2 AND deleted_at IS NULL`, [key, actor])).rows[0]
  }

  async getDraft(actor: string, number: string) {
    if (!positiveId(number) || Number(number) < draftBase) return null
    const row = await this.lookup(actor, number)
    if (!row || row.payload.phase === 'issuing') return null
    return row.payload.phase === 'draft' ? draftOrder(row) : (await this.read(String(row.payload.number), actor)).order
  }

  async notes(actor: string, number: string, owner: string | undefined) {
    if (!positiveId(number)) throw notFound()
    if (Number(number) < draftBase) {
      const {rows} = await this.pool.query(`SELECT 'medusa' AS source FROM "order" o WHERE ${ordinaryOrderSql} AND o.display_id::text=$1
        AND deleted_at IS NULL AND NOT is_draft_order
        AND ($2::text IS NULL OR COALESCE(metadata->>'woo_mobile_staff_id',metadata->>'invoice_created_by')=$2)
        UNION ALL SELECT 'wordpress' FROM d4u_content_record WHERE $2::text IS NULL AND key='order:'||$1
        AND deleted_at IS NULL AND COALESCE(payload->>'type','shop_order')='shop_order'`, [number,owner ?? null])
      if (!rows.length) throw notFound()
      if (rows.length > 1) throw wooError('woocommerce_order_id_conflict','Duplicate order number.',409)
      // Imported order headers and Medusa invoices do not contain Woo comment records.
      return []
    }
    const row = await this.lookup(actor, number)
    if (!row || row.payload.phase === 'issuing') throw notFound()
    // An issued draft alias resolves to a real invoice. A removed native order
    // must stay inaccessible even if the original draft record still exists.
    if (row.payload.phase === 'issued' &&
        !await this.lookup(actor, String(row.payload.number))) throw notFound()
    // customer_note is the buyer's message on the order, independent of Woo order-note entries.
    return []
  }

  async discard(actor: string, number: string) {
    if (!positiveId(number) || Number(number) < draftBase) throw notFound()
    const found = await this.lookup(actor, number)
    if (!found) throw notFound()
    return this.lock(found.id, async () => {
      const row = await this.lookup(actor, number)
      if (!row) throw notFound()
      if (row.payload.phase !== 'draft') {
        throw wooError('woocommerce_mobile_order_submitted', 'This invoice can no longer be discarded.', 409)
      }
      const result = await this.pool.query(`UPDATE d4u_content_record SET deleted_at=now(), updated_at=now()
        WHERE id=$1 AND payload->>'actor'=$2 AND payload->>'phase'='draft' AND deleted_at IS NULL RETURNING id`,
        [row.id, actor])
      if (!result.rows.length) throw notFound()
      return draftOrder(row)
    })
  }

  async update(actor: string, number: string, body: unknown) {
    if (!body || typeof body !== 'object' || Array.isArray(body)) throw wooError('rest_invalid_param','Invalid order update.')
    const found = await this.lookup(actor, number)
    if (!found) throw notFound()
    return this.lock(found.id, async () => {
      const row = await this.lookup(actor, String(found.payload.draftId))
      if (!row) throw notFound()
      const form = row.payload
      const signature = inputHash(body)
      if (form.lastUpdate === signature) return this.issueOrRead(row)
      const {amount, status = form.status} = parseMobileAmount(body, form.amount)
      if (form.phase !== 'draft') {
        if (status !== 'pending' || inputHash(amount) !== inputHash(form.amount)) throw conflict()
        return this.issueOrRead(row)
      }
      if (status === 'pending' && !amount.fees.length) throw wooError('rest_invalid_param','Add a named custom amount before submitting.')
      await this.checkTax(amount)
      Object.assign(form, {amount, status, lastUpdate: signature, phase: status === 'pending' ? 'issuing' : 'draft'})
      await this.save(row)
      return this.issueOrRead(row)
    })
  }
}

export const createWooMobileOrder = (scope: MedusaContainer, actor: string, body: unknown, key?: unknown) => new WooMobileOrders(scope).create(actor, body, key)
export const updateWooMobileOrder = (scope: MedusaContainer, actor: string, number: string, body: unknown) => new WooMobileOrders(scope).update(actor, number, body)
export const getWooMobileOrderDraft = (scope: MedusaContainer, actor: string, number: string) => new WooMobileOrders(scope).getDraft(actor, number)
export const discardWooMobileOrderDraft = (scope: MedusaContainer, actor: string, number: string) => new WooMobileOrders(scope).discard(actor, number)
