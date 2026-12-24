// Immutable formal IDs, never a display number or a payer mailbox. Apply the
// identical family and audience predicates before counting, paging or reading.
export const progressOrderVisibility=`o.deleted_at IS NULL AND NOT o.is_test AND lower(btrim(o.status)) NOT IN ('review','hold')
    AND o.detail_json#>>'{classification,pending}' IS DISTINCT FROM 'true'
    AND NOT EXISTS (SELECT 1 FROM public.d4u_order_source src JOIN public.d4u_flow_order_staging f
      ON f.id=src.source_key WHERE src.order_id=o.id AND src.source_system='flow_staging' AND f.link_source='hold')`

// A draft is visible only through an explicitly issued progress link.
export const storeOrderVisibility = progressOrderVisibility + " AND lower(btrim(o.status))<>'draft'"
