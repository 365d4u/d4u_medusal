import { randomBytes } from 'node:crypto'
import { inspectFlowEmail } from './flow-customer-candidates'

export type FlowCustomerProfile = {
  flow_cus_id:string
  crm_id:string|null
  display_name:string|null
  phone:string|null
  contact_channel:string|null
  raw_email:string|null
  merged_into_cus_id:string|null
  source_updated_at:string|null
  snapshot_at:string
}

function nullable(value:unknown) {
  if (value == null) return null
  if (typeof value !== 'string' || value.includes('\0')) throw new Error('Invalid customer field')
  return value
}

// The source enforces one live CUS per CRM identity. Reject duplicate keys
// before any commit, including duplicates split across page boundaries.
export function validateMirror(rows:FlowCustomerProfile[]) {
  const snapshot = rows[0]?.snapshot_at
  if (typeof snapshot !== 'string' || !Number.isFinite(Date.parse(snapshot)) ||
      Date.parse(snapshot) > Date.now()+60_000) throw new Error('Invalid snapshot')
  const seen = new Set<string>(), identities = new Set<string>()
  return rows.map(row => {
    const flow_cus_id = nullable(row.flow_cus_id)?.trim().toUpperCase()
    const crm_id = nullable(row.crm_id)?.trim() || null
    const source_updated_at = nullable(row.source_updated_at)
    if (!flow_cus_id || seen.has(flow_cus_id) || row.snapshot_at !== snapshot ||
        (crm_id && identities.has(crm_id)) || (source_updated_at !== null && !Number.isFinite(Date.parse(source_updated_at))) ||
        !Object.hasOwn(row,'raw_email') || !Object.hasOwn(row,'crm_id')) throw new Error('Invalid customer snapshot')
    seen.add(flow_cus_id)
    if (crm_id) identities.add(crm_id)
    return {flow_cus_id,crm_id,display_name:nullable(row.display_name),phone:nullable(row.phone),
      contact_channel:nullable(row.contact_channel),raw_email:nullable(row.raw_email),
      merged_into_cus_id:nullable(row.merged_into_cus_id),source_updated_at,snapshot_at:snapshot}
  })
}

export function mirrorEmails(raw:string|null) {
  // B3 trims trailing punctuation and splits complete tokens. Never recover a
  // substring from a malformed token, concatenate fragments or repair domains.
  const {addresses} = inspectFlowEmail((raw ?? '').replaceAll('／','/'))
  return [...addresses].filter(address => inspectFlowEmail(address).email === address)
}

export type MirrorEmail = {
  id:string, flow_cus_id:string, crm_id:string|null, email_normalized:string,
  email_status:'active'|'conflict_multi_cus'|'hold_overflow'|'revoked',
  is_primary:boolean, source:'flow_sync'|'admin_manual'
}
const key = (cus:string,email:string) => cus+'\0'+email

export function planMirror(profiles:FlowCustomerProfile[], existing:MirrorEmail[], revokeMissing:boolean) {
  const prior = new Map(existing.map(row => [key(row.flow_cus_id,row.email_normalized),row]))
  const desired = new Map<string,MirrorEmail>()
  const directory = new Map(profiles.map(row => [row.flow_cus_id,row]))
  const overflow = new Set<string>()
  const parsed = profiles.map(row => {
    const emails = mirrorEmails(row.raw_email)
    const {flow_cus_id,crm_id} = row
    if (emails.length>5) overflow.add(flow_cus_id)
    for (const email_normalized of emails) {
      const k = key(flow_cus_id,email_normalized)
      const old = prior.get(k)
      desired.set(k,old?.source === 'admin_manual' ? old : {
        id:old?.id ?? 'FCE_'+randomBytes(16).toString('hex').toUpperCase(),
        flow_cus_id,crm_id,email_normalized,source:'flow_sync',is_primary:false,
        email_status:emails.length>5 ? 'hold_overflow' : 'active',
      })
    }
    return {row,emails}
  })
  // Include retained and manually granted addresses in C1, even if the owner
  // is outside this import. Never mutate manual grants.
  for (const old of existing) {
    const k = key(old.flow_cus_id,old.email_normalized)
    if (desired.has(k)) continue
    const profile = directory.get(old.flow_cus_id)
    if (old.source === 'admin_manual' || old.email_status === 'revoked') desired.set(k,old)
    else desired.set(k,{...old,crm_id:profile ? profile.crm_id : old.crm_id,
      email_status:revokeMissing ? 'revoked' : overflow.has(old.flow_cus_id) ? 'hold_overflow' : old.email_status,
      is_primary:!revokeMissing && !profile && old.is_primary})
  }

  const owners = new Map<string,string>()
  const shared = new Set<string>()
  for (const e of desired.values()) {
    if (e.email_status === 'revoked') continue
    const identity = e.crm_id ? 'crm:'+e.crm_id : 'cus:'+e.flow_cus_id
    const previous = owners.get(e.email_normalized)
    if (previous && previous !== identity) shared.add(e.email_normalized)
    owners.set(e.email_normalized,identity)
  }
  for (const e of desired.values()) {
    if (e.source === 'flow_sync' && e.email_status !== 'revoked' && shared.has(e.email_normalized)) {
      e.email_status = 'conflict_multi_cus'
      e.is_primary = false
    }
  }
  const customers = parsed.map(({row,emails}) => {
    const primary = emails.map(email => desired.get(key(row.flow_cus_id,email))!).find(e => e.email_status === 'active')
    if (primary?.source === 'flow_sync') primary.is_primary = true
    const audit_status = emails.length>5 ? 'multi_email_overflow' : emails.some(e => shared.has(e)) ? 'conflict_multi_cus'
      : emails.length ? 'ok' : row.raw_email?.trim() ? 'bad_email' : 'no_email'
    return {...row,email_count:emails.length,audit_status}
  })
  return {customers,emails:[...desired.values()]}
}
