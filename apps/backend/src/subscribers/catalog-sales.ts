import type { SubscriberArgs, SubscriberConfig } from '@medusajs/framework'
import { Modules, PriceListStatus } from '@medusajs/framework/utils'
import { updatePriceListsWorkflow } from '@medusajs/medusa/core-flows'
import type { PoolClient } from 'pg'
import { database } from '../modules/payment-shared/security'
import { catalogOffer, saleVersion } from '../lib/storefront-pricing'
import { activeSale } from '../lib/catalog-pricing'
import { invoiceOrder } from '../lib/invoices'

const pendingPrefix = 'catalog-price-list-pending:'

export async function deactivateSalePriceLists(container: any, priceListIds: Iterable<string>) {
  const ids = [...new Set(priceListIds)].filter(id => typeof id === 'string' && id.length > 0)
  if (!ids.length) return
  const pricing = container.resolve(Modules.PRICING)
  const existing = await pricing.listPriceLists({ id: ids })
  const changes = existing
    .filter((list: any) => list.status !== PriceListStatus.DRAFT)
    .map((list: any) => ({ id: list.id, status: PriceListStatus.DRAFT }))
  if (changes.length) {
    await updatePriceListsWorkflow(container).run({ input: { price_lists_data: changes } })
  }
}

export async function drainPendingSalePriceListDeactivations(container: any, dbUrl: string) {
  const db = database(dbUrl)
  const pending = await db.query(
    'SELECT id, key, payload FROM d4u_content_record WHERE key LIKE $1 AND deleted_at IS NULL ORDER BY key',
    [pendingPrefix + '%']
  )
  const failures: unknown[] = []
  for (const record of pending.rows) {
    const listId = record.key.slice(pendingPrefix.length)
    let client: PoolClient | undefined
    let discardClient = false
    try {
      client = await db.connect()
      await client.query('BEGIN')
      // Take locks in the same order as quota deduction. A concurrent re-enable either
      // completes before this check or waits until its previous campaign has been drained.
      const product = await client.query(
        'SELECT metadata FROM product WHERE id=$1 AND deleted_at IS NULL FOR UPDATE',
        [record.payload.product_id]
      )
      const current = await client.query(
        'SELECT id FROM d4u_content_record WHERE id=$1 AND payload=$2::jsonb AND deleted_at IS NULL FOR UPDATE',
        [record.id, JSON.stringify(record.payload)]
      )
      if (current.rows.length) {
        const legacy = product.rows[0]?.metadata?.legacy
        const sale = legacy?.seckill
        const reenabled = legacy?.sale_price_list_id === listId && sale?.enabled === true &&
          typeof sale.total === 'number' && Number.isFinite(sale.total) && sale.total > 0 && activeSale(sale)
        if (!reenabled) await deactivateSalePriceLists(container, [listId])
        await client.query(
          'UPDATE d4u_content_record SET deleted_at=now(), updated_at=now() WHERE id=$1', [record.id]
        )
      }
      await client.query('COMMIT')
    } catch (error) {
      console.error(`Catalog price list ${listId} deactivation failed; pending record ${record.id} will be retried`, error)
      failures.push(error)
      if (client) {
        try {
          await client.query('ROLLBACK')
        } catch (rollbackError) {
          discardClient = true
          console.error(`Could not roll back pending price list ${listId} (record ${record.id})`, rollbackError)
        }
      }
    } finally {
      client?.release(discardClient)
    }
  }
  if (failures.length) throw new AggregateError(failures, 'Catalog sale price list deactivation failed')
}

async function recordPaidCatalogSales({ event, container }: SubscriberArgs<{ id: string }>, dbUrl: string) {
  const db = database(dbUrl)
  const settings = (await db.query(
    "SELECT payload FROM d4u_content_record WHERE key='settings:catalog-parity' AND deleted_at IS NULL"
  )).rows[0]?.payload

  const ids = event.name === 'order.placed' ? [event.data.id] : (await db.query(
    'SELECT order_id FROM order_payment_collection l JOIN payment p ON p.payment_collection_id=l.payment_collection_id WHERE p.id=$1 AND l.deleted_at IS NULL AND p.deleted_at IS NULL',
    [event.data.id]
  )).rows.map(row => row.order_id)

  for (const id of ids) {
    const order = await invoiceOrder(container, { order_id: id })
    const captured = (order.payment_collections || []).reduce((sum: number, c: any) => sum + Number(c.captured_amount || 0), 0)
    if (Date.parse(order.created_at) < Date.parse(settings?.activated_at) || Number(order.total) <= 0 || captured < Number(order.total)) continue

    const productIds = new Set<string>()
    for (const item of order.items || []) if (item.product_id) productIds.add(item.product_id)
    if (!productIds.size) continue
    const client = await db.connect()
    try {
      await client.query('BEGIN')
      const paidKey = 'catalog-paid:' + id
      await client.query('SELECT pg_advisory_xact_lock(hashtext($1))', [paidKey])
      if ((await client.query('SELECT id FROM d4u_content_record WHERE key=$1 AND deleted_at IS NULL', [paidKey])).rows.length) {
        await client.query('ROLLBACK')
        continue
      }
      const sessionIds = (order.payment_collections ?? []).flatMap(c=>(c.payments ?? [])
        .filter(p=>p.captured_at && p.payment_session_id).map(p=>p.payment_session_id))
      const attemptIds = sessionIds.length ? (await client.query(
        'SELECT id FROM d4u_storefront_checkout_attempt WHERE payment_session_id=ANY($1::text[]) AND deleted_at IS NULL',[sessionIds])).rows.map(a=>a.id) : []
      const postings=(order.payment_collections??[]).flatMap(c=>(c.payments??[])
        .filter(p=>p.captured_at && p.data?.unified_posting).map(p=>p.payment_session_id))
      if (postings.length) {
        const verified=await client.query(`SELECT i.id FROM d4u_payment_intent i JOIN order_cart oc
          ON oc.cart_id=i.target_id AND oc.order_id=$2 AND oc.deleted_at IS NULL
          WHERE i.posting_session_id=ANY($1::text[]) AND i.target_type='cart'
            AND i.status IN ('captured_pending_fulfillment','settled')`,[postings,id])
        attemptIds.push(...verified.rows.map(r=>r.id))
      }
      const holdOwners = [...attemptIds,...sessionIds.map(id=>'native:'+id)]
      const holds = holdOwners.length ? (await client.query(
        'SELECT * FROM d4u_catalog_sale_hold WHERE attempt_id=ANY($1::text[]) AND deleted_at IS NULL',[holdOwners])).rows : []
      const managed = !!(attemptIds.length || holds.length)
      if (!managed && !settings?.enabled) { await client.query('ROLLBACK'); continue }
      for (const productId of [...productIds].sort()) {
        // Native media edits read and write metadata in separate Medusa queries.
        await client.query('SELECT pg_advisory_xact_lock(hashtext($1))',['catalog-metadata:'+productId])
        const row = (await client.query('SELECT metadata FROM product WHERE id=$1 AND deleted_at IS NULL FOR UPDATE', [productId])).rows[0]
        const legacy = row?.metadata?.legacy
        if (!legacy || (!managed && !legacy.parity_version)) continue
        const version = saleVersion(legacy,legacy.seckill)
        let quantity = 0
        if (managed) {
          quantity = holds.filter(h=>h.product_id===productId && h.sale_version===version).reduce((n,h)=>n+Number(h.quantity),0)
          if (!quantity) continue
        } else if (activeSale(legacy.seckill) && order.currency_code?.toLowerCase()==='usd') {
          const lines = order.items.filter(item=>item.product_id===productId)
          const ids = lines.map(item=>item.variant_id).filter(Boolean)
          const variants = ids.length ? (await client.query(
            'SELECT id,metadata FROM product_variant WHERE product_id=$1 AND id=ANY($2::text[]) AND deleted_at IS NULL',
            [productId,ids])).rows : []
          for (const line of lines) {
            const variant = variants.find(v=>v.id===line.variant_id)
            if (line.variant_id && !variant) continue
            if (Number(line.unit_price)>0 && catalogOffer(row,variant ?? {},Number(line.unit_price),order.currency_code)?.active)
              quantity += Number(line.quantity)
          }
        }
        const sale = { ...legacy.seckill }
        if (quantity) {
          sale.sold = Number(sale.sold || 0) + quantity
          if (sale.enabled && sale.total != null) sale.total = Math.max(0, Number(sale.total) - quantity)
          if (sale.total === 0) sale.enabled = false
          await client.query(`UPDATE product SET metadata=jsonb_set(metadata,'{legacy,seckill}',$2::jsonb),
            updated_at=now() WHERE id=$1`, [productId,JSON.stringify(sale)])
        }
        // Also reconcile older disabled campaigns whose active list predates the pending ledger.
        if (legacy.seckill && !sale.enabled && legacy.sale_price_list_id) {
          const pendingKey = pendingPrefix + legacy.sale_price_list_id
          await client.query(
            `INSERT INTO d4u_content_record(id,key,payload,created_at,updated_at) VALUES($1,$1,$2,now(),now())
             ON CONFLICT (id) DO UPDATE SET payload=EXCLUDED.payload, deleted_at=NULL, updated_at=now()`,
            [pendingKey, JSON.stringify({ product_id: productId })]
          )
        }
      }
      if (attemptIds.length) await client.query(`UPDATE d4u_storefront_checkout_attempt SET state='completed',order_id=$2,
        action_ciphertext=NULL,failure_code=NULL,updated_at=now() WHERE id=ANY($1::text[])`,[attemptIds,id])
      if (holds.length) await client.query("UPDATE d4u_catalog_sale_hold SET status='converted',updated_at=now() WHERE id=ANY($1::text[]) AND status<>'converted'",[holds.map(h=>h.id)])
      await client.query('INSERT INTO d4u_content_record(id,key,payload,created_at,updated_at) VALUES($1,$2,$3,now(),now())',
        ['catalog-paid_' + id, paidKey, JSON.stringify({ order_id: id })])
      await client.query('COMMIT')
    } catch (error) {
      await client.query('ROLLBACK')
      throw error
    } finally {
      client.release()
    }
  }
}

export default async function catalogSalesHandler(args: SubscriberArgs<{ id: string }>) {
  const dbUrl = process.env.DATABASE_URL!
  await recordPaidCatalogSales(args, dbUrl)
  await drainPendingSalePriceListDeactivations(args.container, dbUrl)
}

export const config: SubscriberConfig = {
  event: ['order.placed', 'payment.captured'],
  context: { subscriberId: 'd4u-catalog-sales' },
}
