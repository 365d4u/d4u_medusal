import type { medusaAccount } from '../../adapters/medusa-account'
import type { Connection } from '../customization/store'
import type { AccountWork } from './database'
import { revokeCustomer } from './sessions'

export async function credentialState(db: Connection, id: string) {
  return (await db.query('SELECT * FROM d4u_customer_credential_state WHERE customer_id=$1',[id])).rows[0]
}

export function importedWordpress(metadata: Record<string,unknown> | null | undefined, providers: {provider: string}[]) {
  return providers.some(p => p.provider === 'wordpress') || (metadata?.source === 'wordpress' && metadata.legacy_id != null)
}

// The customer lock spans the revocation ledger and native provider commits.
export async function verifyMailbox(work: AccountWork, native: ReturnType<typeof medusaAccount>, id: string) {
  const state = await credentialState(work,id)
  if (state && state.password_verified_source !== 'none') return
  const providers = await native.passwordProviders(id)
  const { metadata } = await native.get(id)
  if (importedWordpress(metadata,providers)) {
    await work.query(`INSERT INTO d4u_customer_credential_state(customer_id,password_verified_source) VALUES($1,'wp_imported')
      ON CONFLICT(customer_id) DO UPDATE SET password_verified_source='wp_imported',updated_at=now()`,[id])
  } else if (providers.some(p => p.provider === 'customer-emailpass')) {
    await work.transaction(tx => revokeCustomer(tx,id,'mailbox_takeover'))
    await native.removeNativePassword(id)
    await markPasswordVerified(work,id)
  }
}

export async function markPasswordVerified(db: Connection, id: string) {
  await db.query(`INSERT INTO d4u_customer_credential_state(customer_id,password_verified_source,password_verified_at,tokens_revoked_before)
    VALUES($1,'account_verified',now(),clock_timestamp()) ON CONFLICT(customer_id) DO UPDATE SET
    password_verified_source='account_verified',password_verified_at=now(), updated_at=now(), tokens_revoked_before=clock_timestamp()`,[id])
}
