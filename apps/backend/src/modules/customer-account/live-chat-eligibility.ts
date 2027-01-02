import { hasD4uInvoiceTable } from '../../lib/invoice-pg'
import { guestDepositCardPrefix, type Connection } from '../customization/store'
import { customerChatAccess } from './customer-root'
import type { AccountDatabase } from './database'

export async function isCustomerLiveChatEligible(db: Connection | AccountDatabase, id: string, email: string | null): Promise<boolean> {
  if (process.env.LIVE_CHAT_REQUIRE_ORDER_ENABLED !== 'true') return true
  if ('run' in db) return db.run(work => isCustomerLiveChatEligible(work,id,email))

  const mailbox = email?.trim().toLowerCase() || null
  const family = await customerChatAccess(db,id,mailbox)
  const ids = [...new Set([id,...(family?.active_medusa_customer_ids ?? [])])]
  // A denied family must not fall back to a conflicted mailbox. For guest
  // deposits customer_id may be a card key. Prefer owner_email over payer_email.
  const emails = family?.active_emails ?? (family === undefined && mailbox ? [mailbox] : [])
  const hasD4u = await hasD4uInvoiceTable(db)
  const { rows: [hasCustomOrderTable] } = await db.query<{ ready: boolean }>(
    "SELECT to_regclass('public.d4u_custom_order') IS NOT NULL AS ready",
  )
  const d4uInvoiceClause = hasD4u
    ? `
    OR EXISTS (SELECT 1 FROM public.d4u_invoice di WHERE di.deleted_at IS NULL
      AND di.status <> 'canceled'
      AND (di.owner_customer_id = ANY($2::text[])
        OR (di.owner_customer_id IS NULL AND lower(coalesce(nullif(btrim(di.recipient_email),''), btrim(di.payer_email))) = ANY($3::text[]))))`
    : ''
  const customOrderClause = hasCustomOrderTable?.ready
    ? `
    OR EXISTS (SELECT 1 FROM public.d4u_custom_order co WHERE co.customer_id = ANY($2::text[])
      AND co.deleted_at IS NULL AND (nullif(to_jsonb(co)->>'promoted_at','') IS NOT NULL OR co.medusa_order_id IS NOT NULL)
      AND co.status NOT IN ('draft', 'cancelled'))`
    : ''
  // Native website orders are linked by d4u_order.medusa_order_id. The
  // native branch also covers checkout before that projection is created.
  const {rows:[row]} = await db.query(`SELECT
    EXISTS (SELECT 1 FROM public.d4u_order o WHERE o.customer_no=ANY($1::text[])
      AND o.deleted_at IS NULL AND NOT o.is_test
      AND lower(btrim(o.status)) NOT IN ('cancelled','canceled','hold','review','draft'))
    OR EXISTS (SELECT 1 FROM public."order" n WHERE n.customer_id=ANY($2::text[])
      AND n.deleted_at IS NULL AND n.status<>'canceled')${d4uInvoiceClause}${customOrderClause}
    OR EXISTS (SELECT 1 FROM public.d4u_live_chat_outbound_delivery d
      WHERE d.medusa_customer_id=ANY($2::text[]) AND d.status='sent')
    OR EXISTS (SELECT 1 FROM public.d4u_chat_notice_link l
      WHERE l.medusa_customer_id=ANY($2::text[]) AND l.revoked_at IS NULL)
    OR EXISTS (SELECT 1 FROM public.d4u_payment_intent i
      WHERE i.status IN ('settled','captured_pending_fulfillment','awaiting_clearing')
        AND (i.customer_id=ANY($2::text[]) OR ((i.customer_id IS NULL OR starts_with(i.customer_id,$4))
          AND lower(coalesce(nullif(btrim(i.owner_email),''),btrim(i.payer_email)))=ANY($3::text[]))))
    AS eligible`,[family?.all_customer_nos ?? [],ids,emails,guestDepositCardPrefix])
  return row.eligible
}
