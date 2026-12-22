import { accountEmail } from '../../shared/contracts/account'

export type FlowCustomerCandidate = {
  flow_cus_id: string
  email_normalized: string
  display_name_safe?: string | null
  rule_source: 'B2' | 'B3_CLEAN'
  snapshot_at: string
}

export type FlowProfile = {
  customer_no: string
  email: string | null
  display_name: string | null
  has_products: boolean
}

// Both imports must compare the same keys, including Unicode space and BOM.
export const mailboxWhitespace = ' \t\n\r\v\f\u00a0\u1680\u2000\u2001\u2002\u2003\u2004\u2005\u2006\u2007\u2008\u2009\u200a\u2028\u2029\u202f\u205f\u3000\ufeff'

export function flowMailbox(raw: string) {
  try { return raw.includes('/') ? null : accountEmail(raw) } catch { return null }
}

const commonDomains = ['gmail.com','hotmail.com','outlook.com','yahoo.com','icloud.com']
// Legitimate providers can also be one edit away from a common provider.
const knownDomains = new Set([...commonDomains,'ymail.com','mail.com'])
function oneEdit(a: string, b: string) {
  if (a.length > b.length) return oneEdit(b,a)
  if (b.length - a.length > 1) return false
  let i = 0
  while (i < a.length && a[i] === b[i]) i++
  if (a.length !== b.length) return a.slice(i) === b.slice(i+1)
  return a.slice(i+1) === b.slice(i+1) ||
    (a[i] === b[i+1] && a[i+1] === b[i] && a.slice(i+2) === b.slice(i+2))
}

// A likely typo is grounds to abstain, never to rewrite a domain or guess an alias.
export function inspectFlowEmail(raw: string) {
  const tokens = raw.split(/[\s,;/，；、]+/).filter(Boolean)
  const parsed = tokens.map(token => flowMailbox(token.replace(/[.。]+$/u,'')))
  // Even a rejected cell can claim a mailbox and disqualify another profile.
  const addresses = new Set(parsed.filter((s): s is string => !!s))
  const [address] = addresses
  if (addresses.size !== 1 || parsed.includes(null) || raw.trimStart().startsWith('/')) return { addresses, email:null }
  const domain = address.split('@')[1]
  if (!knownDomains.has(domain) && commonDomains.some(d => oneEdit(domain,d))) return { addresses, email:null }
  return { addresses, email:address }
}

function safeName(value: unknown): string | null {
  if (typeof value !== 'string') return null
  const name = value.trim().replace(/ +/g,' ')
  // Flow has a free-form display_name, not separate given/family names. Do not infer a surname.
  if (name.length > 100 || !/^\p{L}[\p{L}\p{M}’'‐‑-]*(?: \p{L}[\p{L}\p{M}’'‐‑-]*){1,5}$/u.test(name) ||
      /\b(?:unknown|test|customer|user|anonymous|none|null|deleted|guest|instagram|whatsapp|facebook|messenger|tiktok|email|phone|sample|default|placeholder|name)\b/i.test(name)) return null
  return name
}

export function customerCandidates(profiles: FlowProfile[], snapshot_at: string) {
  const owners = new Map<string,number>()
  const seen = new Set<string>()
  const candidates: FlowCustomerCandidate[] = []
  for (const profile of profiles) {
    const { customer_no, email, display_name, has_products } = profile
    if (typeof customer_no !== 'string' || !customer_no.trim() || (email !== null && typeof email !== 'string') ||
        typeof has_products !== 'boolean') throw new Error('Invalid Flow profile')
    const cus = customer_no.trim().toUpperCase()
    if (seen.has(cus)) throw new Error('Duplicate Flow profile')
    seen.add(cus)
    const raw = email ?? ''
    const cell = inspectFlowEmail(raw)
    for (const address of cell.addresses) owners.set(address,(owners.get(address) ?? 0)+1)
    if (!has_products || !/^CUS\d+$/.test(cus) || !cell.email) continue
    // B2 means clean single address here. Only the Medusa-side check knows its actual bucket.
    candidates.push({flow_cus_id:cus,email_normalized:cell.email,display_name_safe:safeName(display_name),
      rule_source:flowMailbox(raw) ? 'B2' : 'B3_CLEAN',snapshot_at})
  }
  return candidates.filter(row => owners.get(row.email_normalized) === 1)
}

// Validate the entire private artifact before applying a limit or starting any writes.
export function validateCustomers(input: FlowCustomerCandidate[]) {
  const emails = new Set<string>()
  const customers = new Set<string>()
  const snapshot = input[0]?.snapshot_at
  if (typeof snapshot !== 'string' || new Date(snapshot).toISOString() !== snapshot ||
      Date.parse(snapshot) > Date.now() + 60_000) throw new Error('Invalid snapshot time')
  const rows = input.map(row => {
    if (!row || row.snapshot_at !== snapshot || typeof row.flow_cus_id !== 'string' ||
        !/^CUS\d+$/.test(row.flow_cus_id) || typeof row.email_normalized !== 'string' ||
        flowMailbox(row.email_normalized) !== row.email_normalized ||
        inspectFlowEmail(row.email_normalized).email !== row.email_normalized ||
        !['B2','B3_CLEAN'].includes(row.rule_source) || customers.has(row.flow_cus_id) || emails.has(row.email_normalized))
      throw new Error('Invalid or conflicting Flow snapshot')
    customers.add(row.flow_cus_id)
    emails.add(row.email_normalized)
    return {flow_cus_id:row.flow_cus_id,email_normalized:row.email_normalized,
      display_name_safe:safeName(row.display_name_safe),rule_source:row.rule_source,snapshot_at:snapshot}
  })
  return rows.sort((a,b) => a.email_normalized < b.email_normalized ? -1 : 1)
}
