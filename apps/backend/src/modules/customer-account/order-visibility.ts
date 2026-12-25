// Applied to every step from the order's customer to its active root. A second
// active mailbox cannot override an unresolved conflict on the same profile.
export const safeOrderProfile = `p.audit_status<>'conflict_multi_cus'
    AND NOT EXISTS (SELECT 1 FROM public.d4u_customer_identity blocked
      WHERE blocked.customer_no=p.customer_no AND blocked.status='conflict')`

// Staging supplies aliases and the explicit invalid-number veto only. Historical
// mailbox decisions do not determine ownership of an assigned formal order.
const validOrder = `o.deleted_at IS NULL
    AND (upper(btrim(o.order_no)) ~ '^[A-Z0-9][A-Z0-9 _/-]{0,79}$'
      OR (o.fulfillment_mode='standard' AND btrim(o.order_no) ~ '^#[0-9]{1,20}$'))
    AND NOT EXISTS (SELECT 1 FROM public.d4u_order_source src
      LEFT JOIN public.d4u_flow_order_staging f ON f.id=src.source_key
      WHERE src.order_id=o.id AND src.source_system='flow_staging'
        AND (f.id IS NULL OR f.audit_bucket='BAD_ORDER_NO'))`

export const assignedOrder = `${validOrder}
    AND (nullif(btrim(o.customer_no),'') IS NOT NULL OR native.id IS NOT NULL)`

const safeStatus=`NOT o.is_test AND lower(btrim(o.status)) NOT IN ('review','hold')
    AND o.detail_json#>>'{classification,pending}' IS DISTINCT FROM 'true'`

// A draft is visible only through an explicitly issued progress link.
export const progressOrderVisibility=`${assignedOrder} AND ${safeStatus}`
export const storeOrderVisibility = `${validOrder} AND ${safeStatus}` + " AND lower(btrim(o.status))<>'draft'"
