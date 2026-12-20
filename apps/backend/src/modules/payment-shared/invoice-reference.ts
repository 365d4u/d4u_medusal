import { database } from './security'

// Store payment-session data can also come from a browser. Only a managed
// invoice on this exact collection may supply a merchant invoice number.
export async function managedInvoice(url: string, session: string, provider: string, data?: Record<string, unknown>) {
  if (data?.invoice_number == null) return null
  const number = String(data.invoice_number)
  if (!/^[1-9]\d{0,12}$/.test(number)) throw new Error('Invalid invoice number')
  const { rows: [invoice] } = await database(url).query(`SELECT i.payload->>'created_by' AS issuer
    FROM payment_session s JOIN d4u_content_record i ON i.payload->>'payment_collection_id'=s.payment_collection_id
    WHERE s.id=$1 AND s.provider_id=$2 AND s.deleted_at IS NULL AND i.deleted_at IS NULL
      AND i.key='invoice:'||$3 AND i.payload->>'display_id'=$3
      AND s.amount=(i.payload->>'amount')::numeric
      AND lower(s.currency_code)=lower(i.payload->>'currency_code')
      AND coalesce(i.payload->>'payment_provider','pp_paypal_paypal')=$2
      AND coalesce(i.payload->>'payment_version','0')=$4`,
    [session, provider, number, String(data.invoice_payment_version)])
  if (!invoice) throw new Error('Managed invoice required')
  return { number, legacy: invoice.issuer === 'api:woo-bill' && /^1\d{5}$/.test(number) }
}

// Persist one append-only list per invoice. The unique live key serializes
// retries across workers, including retries after a failed session was deleted.
// The original Woo terminal may still notify using its bare six-digit number.
export async function oceanInvoiceReference(url: string, invoice: {number: string; legacy: boolean}, session: string) {
  const key = 'ocean-invoice-refs:' + invoice.number
  const { rows: [saved] } = await database(url).query(`
    INSERT INTO d4u_content_record AS r (id,key,payload,created_at,updated_at)
    VALUES ($1,$1,jsonb_build_object('sessions',jsonb_build_array($2::text)),now(),now())
    ON CONFLICT (key) WHERE deleted_at IS NULL DO UPDATE SET updated_at=now(),
      payload=CASE WHEN (r.payload->'sessions') ? $2::text THEN r.payload
        ELSE jsonb_set(r.payload,'{sessions}',(r.payload->'sessions') || (excluded.payload->'sessions')) END
    RETURNING payload->'sessions' AS sessions`, [key, session])
  const index = saved.sessions.indexOf(session)
  if (index < 0) throw new Error('Missing invoice reference')
  if (index === 0 && !invoice.legacy) return invoice.number
  return invoice.number + '-' + String(index + 1).padStart(2, '0')
}

export async function oceanSessionId(url: string, reference: string) {
  if (typeof reference === 'string' && reference.startsWith('payses_')) return reference
  const match = typeof reference === 'string' && /^([1-9]\d{0,12})(?:-(\d{2,9}))?$/.exec(reference)
  if (!match || match[2] === '00') throw new Error('Invalid merchant order number')
  const { rows: [row] } = await database(url).query(`
    SELECT payload->'sessions'->>($2::int) AS session_id FROM d4u_content_record
    WHERE key=$1 AND deleted_at IS NULL`, ['ocean-invoice-refs:' + match[1], Number(match[2] ?? 1) - 1])
  if (!row?.session_id?.startsWith('payses_')) throw new Error('Unknown merchant order number')
  // Lookup is only routing. The provider verifies the exact signed reference,
  // amount, currency and session before persisting any evidence.
  return row.session_id as string
}
