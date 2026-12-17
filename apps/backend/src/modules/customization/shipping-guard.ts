import type { ShippingBillOverrideAudit, ShippingBillOverrideInput, UnpaidShippingBillWarning } from '../../shared/contracts'
import { CustomizationError, type Connection } from './store'

export class UnpaidShippingBills extends CustomizationError {
  constructor(readonly unpaid_shipping_bills: UnpaidShippingBillWarning['unpaid_shipping_bills']) {
    super(409,'UNPAID_SHIPPING_BILL_WARNING','Shipping fees are unpaid. Confirm shipment with a reason to proceed.')
  }
  response() {
    return { code: this.code, message: this.message, unpaid_shipping_bills: this.unpaid_shipping_bills }
  }
}

export interface ShippingOverride {
  ids: string[]
  audit: ShippingBillOverrideAudit
}

// Capture the exact set staff overrode under the same lock as the fulfillment
// claim. A later bill must never inherit an earlier authorization.
export async function shippingGuard(db: Connection, type: 'custom_order' | 'native_order', id: string,
  input: ShippingBillOverrideInput, staffId: string, action: 'ship' | 'fulfill', actionId: string): Promise<ShippingOverride | undefined> {
  const { rows } = await db.query<UnpaidShippingBillWarning['unpaid_shipping_bills'][number]>(`SELECT id,bill_no,source_order_type,source_order_id,source_order_no,status,
    original_shipping_method,requested_shipping_method,amount_cents,currency_code FROM d4u_shipping_fee_bill
    WHERE source_order_type=$1 AND source_order_id=$2 AND status='unpaid' AND deleted_at IS NULL ORDER BY id FOR UPDATE`,[type,id])
  if (!rows.length) return
  const reason = typeof input.force_ship_reason === 'string' && input.force_ship_reason.trim()
  if (!staffId || input.force_ship_with_unpaid_shipping_bill !== true || !reason || reason.length > 500 || reason.includes('\0'))
    throw new UnpaidShippingBills(rows.map(r => ({ ...r, amount_cents: Number(r.amount_cents) })))
  return { ids: rows.map(r => r.id), audit: { staff_id: staffId, action, action_id: actionId, reason, at: new Date().toISOString() } }
}

export async function recordShippingOverride(db: Connection, override?: ShippingOverride) {
  if (!override) return
  await db.query(`UPDATE d4u_shipping_fee_bill SET override_ship_audit_json=coalesce(override_ship_audit_json,'[]'::jsonb)||$2::jsonb,
    updated_at=clock_timestamp(),version=version+1 WHERE id IN (
      SELECT id FROM d4u_shipping_fee_bill WHERE id=ANY($1::text[]) ORDER BY id FOR UPDATE
    ) AND NOT coalesce(override_ship_audit_json,'[]'::jsonb) @> $3::jsonb`,
    [override.ids,JSON.stringify([override.audit]),JSON.stringify([{action_id:override.audit.action_id}])])
}
