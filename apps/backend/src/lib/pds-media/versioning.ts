import { revisionRank, type StageState } from '../../modules/customer-account/pds-order-media-plan'

const hour = 60 * 60 * 1000

// A scan replaces source_updated_at. Carry its decision only on this generation
// until commit, so a deletion during processing cannot bypass receipt checks.
export const deletedRevision = 'deleted_receipt_revision'

export function pastRevisionWindow(at:number, previous:number) {
  return Number.isFinite(at) && Number.isFinite(previous) && at-previous>hour
}

type Media = StageState['media'][number]
type Receipt = {
  stage_media_id:string|null, source_updated_at:Date|null, version_hint:string|null,
  r2_sha256:string, status:string
}

export function adminLatestAt(state:StageState) {
  return Math.max(...state.media.filter(m=>m.source_system==='website_admin')
    .map(m=>Math.max(+m.created_at,Number(m.updated_at)*1000)))
}

export function protectedByAdmin(state:StageState,source:Date|null) {
  const latest = adminLatestAt(state)
  return latest!==-Infinity && (!source || !(+source>latest+hour))
}

export function stageDigests(state:StageState) {
  return new Set(state.media.flatMap(m=>/\/([a-f0-9]{64})\.[a-z0-9]+$/i.exec(m.media_url)?.[1].toLowerCase() ?? []))
}

// Called under the order lock. Simulate each insertion before choosing the next
// target, so a single transaction and a sequence of commits use the same window.
export function allocateVersions(state:StageState, prior:Receipt[], files:Receipt[]) {
  const versions = new Map<string,number>()
  const replacements = new Set<string>()
  const admin = adminLatestAt(state)
  const frozen = new Set(state.media.filter(m=>m.source_system==='website_admin' || !m.is_visible).map(m=>m.version_no))
  const adminVersion = Math.max(0,...state.media.filter(m=>m.source_system==='website_admin').map(m=>m.version_no))
  let latest = Math.max(0,...state.versions.map(v=>v.version_no),...state.media.map(m=>m.version_no))
  const current = state.media.filter(m=>m.version_no===latest && m.source_system==='pds_order_media')
  const captured = (m:Media)=>+(m.captured_at ?? m.created_at)
  let last = Math.max(...current.map(captured))
  const ranks = prior.filter(r=>r.status==='committed' && current.some(m=>m.id===r.stage_media_id))
    .map(r=>revisionRank(r.version_hint))
  let rank = ranks.length ? Math.max(...ranks) : Math.max(0,latest-1)
  const time = (f:Receipt)=>f.source_updated_at?.getTime() ?? NaN
  const ordered = [...files].sort((a,b)=>time(a)-time(b) || revisionRank(a.version_hint)-revisionRank(b.version_hint))
  for (const f of ordered) {
    if (versions.has(f.r2_sha256)) continue
    const old = state.media.find(m=>m.id===f.stage_media_id)
    const at = time(f)
    const nextRank = revisionRank(f.version_hint)
    if (!Number.isFinite(at) || nextRank<0 || (old && at<captured(old))) return
    const higher = nextRank>rank
    if (old && old.version_no>adminVersion && !frozen.has(old.version_no) && !pastRevisionWindow(at,captured(old)) && !higher) {
      replacements.add(old.id)
      continue
    }
    // A late sibling may arrive out of order. Never put a stale overwrite into
    // a newer unrelated batch, or reuse the version containing its own old row.
    const deleted = !!f.stage_media_id && !old
    const timed = !!f.stage_media_id || admin!==-Infinity || frozen.size>0 || nextRank>0
    if (timed && at<last-hour) return
    // V1 cannot be a later batch. A retained empty version also counts toward max+1.
    const needsNext = deleted && (latest===1 || last===-Infinity)
    if (!latest || needsNext || (adminVersion>0 && last===-Infinity) || frozen.has(latest) || old?.version_no===latest || higher ||
      (timed && last!==-Infinity && (pastRevisionWindow(at,last) || last<=admin+hour))) {
      latest++
      last = -Infinity
      rank = 0
    }
    versions.set(f.r2_sha256,latest)
    last = Math.max(last,at)
    rank = Math.max(rank,nextRank)
  }
  return {versions,replacements}
}
