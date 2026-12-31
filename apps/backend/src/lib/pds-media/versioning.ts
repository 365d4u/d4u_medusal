import { revisionRank, type StageState } from '../../modules/customer-account/pds-order-media-plan'
import { stageMediaLimit } from '../../shared/contracts'

const hour = 60 * 60 * 1000
export function pastRevisionWindow(at:number, previous:number) {
  return Number.isFinite(at) && Number.isFinite(previous) && at-previous>hour
}

type Receipt = {
  stage_media_id:string|null, source_updated_at:Date|null, version_hint:string|null,
  r2_sha256:string, status:string, committed_url?:string|null, committed_stamp?:string|null,
  media_kind?:string, pds_file_id?:string
}

export function stageDigests(state:StageState) {
  return new Set(state.media.flatMap(m=>/\/([a-f0-9]{64})\.[a-z0-9]+$/i.exec(m.media_url)?.[1].toLowerCase() ?? []))
}

export const reworkNote = 'PDS 返工'
const rankOf = (f:Receipt)=>Math.max(0,revisionRank(f.version_hint))
const time = (f:Receipt)=>f.source_updated_at?.getTime() ?? 0
const compare = (a:string,b:string)=>a<b?-1:a>b?1:0

// Called under the order lock. Only the gallery row supplies the correction clock:
// a scan or retry may already have overwritten the source timestamp on its receipt.
export function allocateVersions(state:StageState, prior:Receipt[], files:Receipt[]) {
  const versions = new Map<string,number>()
  const replacements = new Set<string>()
  const rework = new Set<number>()
  const frozen = new Set(state.media.filter(m=>m.source_system==='website_admin' || !m.is_visible).map(m=>m.version_no))
  const latest = Math.max(0,...state.versions.map(v=>v.version_no),...state.media.map(m=>m.version_no))
  const current = state.media.filter(m=>m.version_no===latest && m.source_system==='pds_order_media')
  const captured = (m:StageState['media'][number])=>+(m.captured_at ?? m.created_at)
  const last = Math.max(...current.map(captured))
  const rank = Math.max(0,...prior.filter(r=>r.status==='committed' && current.some(m=>m.id===r.stage_media_id)).map(rankOf))
  const limit = stageMediaLimit(state.stage)
  const ordered = [...files].sort((a,b)=>Number(a.version_hint==='rework')-Number(b.version_hint==='rework') ||
    rankOf(a)-rankOf(b) || time(a)-time(b) || compare(a.pds_file_id??'',b.pds_file_id??'') ||
    compare(a.r2_sha256,b.r2_sha256))
  const seen = new Set<string>()
  const groups = new Map<number|string,Receipt[]>()
  const occupied = state.media.filter(m=>m.version_no===latest && m.source_system!=='croper').length
  let next = latest
  for (const f of ordered) {
    if (seen.has(f.r2_sha256)) continue
    seen.add(f.r2_sha256)
    const old = state.media.find(m=>m.id===f.stage_media_id)
    const redo = f.version_hint==='rework'
    const key = redo ? 'rework' : rankOf(f)
    if (old && old.version_no===latest && !redo && !frozen.has(latest) && rankOf(f)<=rank &&
      old.source_system==='pds_order_media' && old.media_url===f.committed_url && old.updated_at===f.committed_stamp &&
      old.media_type===f.media_kind && time(f)>=captured(old) && !pastRevisionWindow(time(f),captured(old))) {
      replacements.add(old.id)
      continue
    }
    if (!groups.has(key)) groups.set(key,[])
    groups.get(key)!.push(f)
  }
  for (const [key,batch] of groups) {
    const redo = key==='rework'
    const force = batch.some(f=>{
      const linked = !!(f.stage_media_id || f.committed_url)
      const old = state.media.find(m=>m.id===f.stage_media_id)
      return (linked && (!old || old.version_no===latest)) ||
        ((linked || frozen.size || rankOf(f)>0) && last!==-Infinity && Math.abs(time(f)-last)>hour)
    })
    if (!next || next!==latest || redo || force || frozen.has(latest) || (typeof key==='number' && key>rank) ||
      state.versions.some(v=>v.version_no===latest && v.revision_note===reworkNote) ||
      occupied+batch.length>limit) next++
    for (const [i,f] of batch.entries()) {
      if (i && i%limit===0) next++
      versions.set(f.r2_sha256,next)
      if (redo) rework.add(next)
    }
  }
  return {versions,replacements,rework}
}
