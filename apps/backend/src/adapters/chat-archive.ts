import { createHash } from 'node:crypto'
import type { Connection } from '../modules/customization/store'
import { chatFailure, chatStep } from './chat-diagnostics'
import type { ChatAccount, ChatSources } from './chat-sources'

// Display approval for one historical snapshot, independent of delivery receipts.
const approvedDigest = 'f6f7bc72d6bb44ac6e6b03fa95cc96e727cbbb76c02294e01e24c30068f2f71b'
export type ArchiveIndex = ReadonlyMap<string,string>

const encodedIndexes = new WeakMap<ArchiveIndex,string>()

// Only server-authorized readers can opt in. Preview must also be bound to a
// specific read-only view. Neither this audience nor the target comes from query parameters.
export async function archiveFor(user:ChatAccount,source:ChatSources,owner:string,mediaId?:string) {
  const preview = user.audience === 'staff-preview' && /^storefront-preview:[A-Za-z0-9_-]{43}$/.test(user.family)
  if ((!preview && user.audience !== 'customer') || source.workspace !== '1' || owner !== '46678') return
  const index = await source.loadArchive?.(source.crm,user)
  if (!index?.size) return
  if (mediaId) {
    const digest = index.get(mediaId)
    return digest ? JSON.stringify({[mediaId]:digest}) : undefined
  }
  let encoded = encodedIndexes.get(index)
  if (!encoded) {
    encoded = JSON.stringify(Object.fromEntries(index))
    encodedIndexes.set(index,encoded)
  }
  return encoded
}

// Bind every approved ID to the exact display payload and its original owner.
// The parameter is supplied by the server only. No ID range grants visibility.
export const archiveFingerprint = `encode(sha256(convert_to(jsonb_build_array(
  c.workspace_id,c.customer_id,c.channel_account_id,c.id,c.channel,m.id,
  m.direction,m.sender_type,m.kind,extract(epoch from m.timeline_at)::numeric(20,6),
  m.text_body,m.attachment_count,m.attachments
)::text,'UTF8')),'hex')`

const archiveScope = `c.workspace_id=1 AND c.customer_id=46678 AND c.channel_account_id=5
    AND c.channel='instagram' AND c.id=50020 AND m.direction='outbound'
    AND m.sender_type='operator'`

// Only ID/digest pairs leave the replica. Bounds locate the original import;
// the entire ordered list must match the independently approved snapshot.
async function checkArchive(crm:Connection, expected:string): Promise<ArchiveIndex | undefined> {
  const {rows} = await crm.query<{id:string; fp:string}>(`SELECT m.id::text AS id, ${archiveFingerprint} AS fp
    FROM public.channel_conversations c
    JOIN public.customers u ON u.id=c.customer_id
    JOIN public.channel_accounts a ON a.id=c.channel_account_id AND a.workspace_id=c.workspace_id AND a.channel=c.channel
    JOIN public.messages m ON m.channel_conversation_id=c.id
    WHERE ${archiveScope} AND u.status='active' AND u.merged_into_customer_id IS NULL
      AND c.merged_into_customer_id IS NULL AND m.id BETWEEN 6589899 AND 6591530
    ORDER BY m.id LIMIT 912`)
  if (rows.length !== 911) return
  const digest = createHash('sha256').update(rows.map(row=>row.id+':'+row.fp).join(',')).digest('hex')
  if (digest !== expected) return
  const index = new Map(rows.map(row=>[row.id,row.fp]))
  if (index.size === 911) return index
}

// Only the verified ID/digest index survives across requests. Every page and
// media lookup still checks live ownership, suppression and the row digest.
export function archiveReader(ownerDigest:string, batchDigest:string) {
  let snapshot:Promise<ArchiveIndex | undefined> | undefined
  return async (crm:Connection,user:ChatAccount): Promise<ArchiveIndex | undefined> => {
    // The pinned pair is the unique active Medusa account and its normalized
    // verified mailbox. A later email change must not transfer this permission.
    const identity = createHash('sha256').update(
      'support-history-v1|46678|CUS000584|'+user.id+'|'+user.email
    ).digest('hex')
    if (identity !== ownerDigest) return
    if (!snapshot) {
      chatStep('archive_check')
      snapshot = checkArchive(crm,batchDigest).then(index=>{
        if (!index) {
          snapshot = undefined
          chatFailure(null,'archive_mismatch')
        }
        return index
      }).catch(error=>{
        snapshot = undefined
        chatFailure(error)
        return undefined
      })
    }
    return snapshot
  }
}

export const loadChatArchive = archiveReader(
  '203a2c49650cd658133e37a1fdd1a85fe3a2d88e2d49b21929b1b079d8a7e338',approvedDigest,
)

export function archiveCondition(data:string | undefined, index:number) {
  if (!data) return { match:'FALSE', params:[] }
  const match = `(${archiveScope}
    AND ($${index}::jsonb ->> m.id::text) = ${archiveFingerprint})`
  return { match, params:[data] }
}
