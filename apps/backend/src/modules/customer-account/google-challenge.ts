import { randomBytes } from 'node:crypto'
import type { GoogleChallenge } from '../../shared/contracts'
import type { Connection } from '../customization/store'
import type { AccountWork } from './database'
import { AccountError } from './errors'
import { tokenHash } from './sessions'

const ttl = 300
const invalid = () => new AccountError(401,'INVALID_GOOGLE_CHALLENGE')

export async function issueGoogleChallenge(db: Connection): Promise<GoogleChallenge> {
  const nonce = randomBytes(32).toString('base64url')
  const challenge_token = randomBytes(32).toString('base64url')
  await db.query(`INSERT INTO d4u_customer_google_challenge(token_hash,nonce_hash,expires_at)
    VALUES($1,$2,clock_timestamp()+$3*interval '1 second')`,[tokenHash(challenge_token),tokenHash(nonce),ttl])
  return { nonce,challenge_token,expires_in_seconds:ttl }
}

// Only call after signature, issuer, client and expiry validation. The session
// lock spans the OTP transaction and the eventual account-session commit.
export async function googleChallenge(work: AccountWork, input: { challenge_token?: string; id_token: string; code?: string },
  claims: { nonce?: string; allow_nonce_less_native?: boolean }) {
  if (!input.challenge_token && !claims.nonce && claims.allow_nonce_less_native) return
  if (!input.challenge_token || !claims.nonce) throw invalid()
  const key = tokenHash(input.challenge_token)
  const digest = tokenHash(input.id_token)
  await work.lock('google-challenge:' + key)
  const { rows: [row] } = await work.query(`SELECT pending_id_token_hash FROM d4u_customer_google_challenge
    WHERE token_hash=$1 AND nonce_hash=$2 AND consumed_at IS NULL AND expires_at>clock_timestamp()`,
    [key,tokenHash(claims.nonce)])
  if (!row || (row.pending_id_token_hash && (!input.code || row.pending_id_token_hash !== digest))) throw invalid()
  return {
    pending: !!row.pending_id_token_hash,
    async bindOtp() {
      const result = await work.query(`UPDATE d4u_customer_google_challenge SET pending_id_token_hash=$2
        WHERE token_hash=$1 AND pending_id_token_hash IS NULL AND consumed_at IS NULL
        AND expires_at>clock_timestamp() RETURNING token_hash`,[key,digest])
      if (!result.rows.length) throw invalid()
    },
    async consume(tx: Connection) {
      const result = await tx.query(`UPDATE d4u_customer_google_challenge SET consumed_at=clock_timestamp()
        WHERE token_hash=$1 AND consumed_at IS NULL AND expires_at>clock_timestamp()
        AND pending_id_token_hash IS NOT DISTINCT FROM $2 RETURNING token_hash`,[key,row.pending_id_token_hash])
      if (!result.rows.length) throw invalid()
    },
  }
}
