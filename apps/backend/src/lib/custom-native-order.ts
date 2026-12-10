// Legacy projections operate on native order metadata even before the custom ledger is installed.
export function isCustomNativeOrder(metadata: Record<string, unknown> | null | undefined) {
  return metadata?.d4u_ledger_authority === 'customization_module' || metadata?.order_kind === 'custom_bespoke' ||
    (metadata?.custom_order_id != null && metadata.custom_order_id !== '')
}

// The native order is aliased as o in both Woo reads and paid-notification reconciliation.
export const legacyNativeOrderSql = `COALESCE(o.metadata->>'d4u_ledger_authority', '') <> 'customization_module'
  AND COALESCE(o.metadata->>'order_kind', '') <> 'custom_bespoke'
  AND COALESCE(o.metadata->>'custom_order_id', '') = ''`
