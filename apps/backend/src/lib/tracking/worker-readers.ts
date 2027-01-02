import type { TrackingDatabase } from '../../modules/tracking/service'
import { attachLegacyDirectSettlement, buildD4uInvoiceOrderSnapshot, findD4uInvoiceById, isD4uInvoiceId } from '../invoice-pg'
import type { TrackingReaders } from './dispatcher'

// Minimal, read-only equivalents of the dispatcher graph projections. No
// Medusa application boot, subscribers, provider initialization or schedulers.
const address = `json_build_object('first_name',a.first_name,'last_name',a.last_name,
  'city',a.city,'province',a.province,'postal_code',a.postal_code,'country_code',a.country_code,
  'phone',a.phone,'is_default_billing',true)`

export function workerReaders(db: TrackingDatabase): TrackingReaders {
  return {
    async customer(id,enrich) {
      const {rows} = await db.query(`SELECT c.email,c.phone,c.first_name,c.last_name,
          CASE WHEN a.id IS NOT NULL THEN json_build_array(${address}) END AS addresses
        FROM customer c LEFT JOIN customer_address a ON $2 AND a.customer_id=c.id
          AND a.is_default_billing AND a.deleted_at IS NULL
        WHERE c.id=$1 AND c.deleted_at IS NULL`,[id,enrich])
      return rows[0]
    },
    async order(id) {
      if (isD4uInvoiceId(id)) {
        const inv = await findD4uInvoiceById(db as any, id)
        if (!inv) return undefined
        return {
          email: inv.payer_email || inv.email,
          billing_address: inv.billing_address_json
            ? { ...inv.billing_address_json, is_default_billing: true }
            : null,
        }
      }
      const {rows} = await db.query(`SELECT o.email,${address} AS billing_address
        FROM "order" o LEFT JOIN order_address a ON a.id=o.billing_address_id AND a.deleted_at IS NULL
        WHERE o.id=$1 AND o.deleted_at IS NULL`,[id])
      return rows[0]
    },
    async invoice(id) {
      if (isD4uInvoiceId(id)) {
        const inv = await findD4uInvoiceById(db as any, id)
        if (!inv) throw new Error('Tracking invoice unavailable')
        return buildD4uInvoiceOrderSnapshot(db as any, inv, { includeProtection: false })
      }
      // Preserve every live capture and the current order version. The shared
      // verifier still checks the single winner, contact, owner and amounts.
      const {rows:[order]} = await db.query(`SELECT o.id,o.customer_id,o.email,o.currency_code,o.metadata,
          s.totals->>'current_order_total' AS total,
          (SELECT json_agg(json_build_object('id',c.id,'payments',(
            SELECT json_agg(json_build_object('id',p.id,'amount',p.amount::text,'captured_at',p.captured_at,
              'payment_session_id',p.payment_session_id,'provider_id',p.provider_id,
              'data',json_build_object('binding',p.data->'binding','invoice_payment_version',p.data->'invoice_payment_version'),
              'captures',(SELECT json_agg(json_build_object('id',cap.id)) FROM capture cap
                WHERE cap.payment_id=p.id AND cap.deleted_at IS NULL)))
            FROM payment p WHERE p.payment_collection_id=c.id AND p.deleted_at IS NULL)))
          FROM order_payment_collection l JOIN payment_collection c ON c.id=l.payment_collection_id
            AND c.deleted_at IS NULL WHERE l.order_id=o.id AND l.deleted_at IS NULL) AS payment_collections
        FROM "order" o JOIN order_summary s ON s.order_id=o.id AND s.version=o.version AND s.deleted_at IS NULL
        WHERE o.id=$1 AND o.deleted_at IS NULL`,[id])
      if (!order) throw new Error('Tracking invoice unavailable')
      if (order.metadata?.is_invoice === true) {
        await attachLegacyDirectSettlement(db as any, order)
      }
      return order
    },
  }
}
