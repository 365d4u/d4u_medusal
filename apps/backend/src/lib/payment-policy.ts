// The archived Woo issuer is assigned by resolveWooInvoice, never by a payer.
export function legacyInstallments(record: { created_by?: unknown; display_id?: unknown; currency_code?: unknown }) {
  return record.created_by === 'api:woo-bill' && /^1\d{5}$/.test(String(record.display_id))
    && String(record.currency_code).toLowerCase() === 'usd'
}

// Retain the response shape for older storefronts. Historical thresholds are informational only.
export function oceanPolicy() {
  return { enabled: false, threshold: 1000, currency: 'usd' }
}
