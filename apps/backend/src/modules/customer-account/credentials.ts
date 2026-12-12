import type { medusaAccount } from '../../adapters/medusa-account'
import type { Connection } from '../customization/store'
import type { AccountWork } from './database'
import { revokeCustomer } from './sessions'

export async function credentialState(db: Connection, id: string) {
  return (await db.query('SELECT * FROM d4u_customer_credential_state WHERE customer_id=$1',[id])).rows[0]
}

// The customer lock spans the revocation ledger and native provider commits.
export async function verifyMailbox(work: AccountWork, native: ReturnType<typeof medusaAccount>, id: string) {
  const state = await credentialState(work,id)
  if (state?.password_verified_source === 'account_verified') return
  const untrusted = (await native.passwordProviders(id)).filter(p => p.provider === 'customer-emailpass')
  if (!untrusted.length) return
  await work.transaction(tx => revokeCustomer(tx,id,'mailbox_takeover'))
  await native.removePasswordProviders(untrusted.map(p => p.id))
  await markPasswordVerified(work,id)
}

export async function markPasswordVerified(db: Connection, id: string) {
  await db.query(`INSERT INTO d4u_customer_credential_state(customer_id,password_verified_source,password_verified_at,tokens_revoked_before,wp_password_retired_at)
    VALUES($1,'account_verified',now(),clock_timestamp(),now()) ON CONFLICT(customer_id) DO UPDATE SET
    password_verified_source='account_verified',password_verified_at=now(),
    wp_password_retired_at=coalesce(d4u_customer_credential_state.wp_password_retired_at,now()),updated_at=now(), tokens_revoked_before=clock_timestamp()`,[id])
}
