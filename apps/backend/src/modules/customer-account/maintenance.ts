import type { Connection } from '../customization/store'
import { boundedBatch, expireAuthMail } from './outbox'

export async function purgeExpiredAccountRecords(tx: Connection, { now,batchSize }: { now: Date; batchSize: number }) {
  const params = [now,boundedBatch(batchSize)]
  await expireAuthMail(tx,now,batchSize)
  await tx.query(`DELETE FROM d4u_customer_google_challenge WHERE token_hash IN (
    SELECT token_hash FROM d4u_customer_google_challenge WHERE expires_at<=$1
    ORDER BY expires_at LIMIT $2 FOR UPDATE SKIP LOCKED)`,params)
  const otps = await tx.query(`DELETE FROM d4u_customer_auth_otp WHERE id IN (
    SELECT id FROM d4u_customer_auth_otp WHERE expires_at<=$1 ORDER BY expires_at,id LIMIT $2 FOR UPDATE SKIP LOCKED) RETURNING id`,params)
  const mail = await tx.query(`DELETE FROM d4u_customer_auth_mail_outbox WHERE id IN (
    SELECT id FROM d4u_customer_auth_mail_outbox WHERE status IN ('sent','expired','failed','skipped') AND expires_at<=$1
    ORDER BY expires_at,id LIMIT $2 FOR UPDATE SKIP LOCKED) RETURNING id`,params)
  const receipts = await tx.query(`UPDATE d4u_customer_refresh_session SET rotation_receipt_ciphertext=NULL,rotation_grace_until=NULL
    WHERE id IN (SELECT id FROM d4u_customer_refresh_session WHERE rotation_grace_until<=$1 ORDER BY rotation_grace_until,id
    LIMIT $2 FOR UPDATE SKIP LOCKED) RETURNING id`,params)
  const sessions = await tx.query(`DELETE FROM d4u_customer_refresh_session WHERE id IN (
    SELECT s.id FROM d4u_customer_refresh_session s WHERE (s.expires_at<=$1 OR s.revoked_at<=$1::timestamptz-interval '30 days')
    AND NOT EXISTS (SELECT 1 FROM d4u_customer_refresh_session peer WHERE peer.family_id=s.family_id AND peer.expires_at>$1
       AND (peer.revoked_at IS NULL OR peer.revoked_at>$1::timestamptz-interval '30 days'))
    ORDER BY s.expires_at,s.id LIMIT $2 FOR UPDATE OF s SKIP LOCKED) RETURNING id`,params)
  return { otps: otps.rows.length, mail: mail.rows.length, receipts: receipts.rows.length, sessions: sessions.rows.length }
}
