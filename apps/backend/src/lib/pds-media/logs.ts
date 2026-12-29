import type { Pool } from 'pg'
import { z } from 'zod'
import { ORDER_STAGE_MEDIA_BUCKETS } from '../../shared/contracts'

const integer = z.string().regex(/^\d+$/).transform(Number).pipe(z.int().nonnegative())
export const logQuery = z.strictObject({
  status:z.enum(['all','needs_review','failed','skipped','committed']).default('all'),
  range:z.enum(['today','7d','30d','all']).default('7d'),
  drive_id:z.enum(['all','1070','1040']).default('all'),
  stage:z.enum(['all',...ORDER_STAGE_MEDIA_BUCKETS]).default('all'),
  q:z.string().trim().regex(/^[^\x00]*$/).transform(s=>Array.from(s).slice(0,100).join('')).optional(),
  limit:integer.refine(n=>n>0).transform(n=>Math.min(100,n)).default(30),
  offset:integer.default(0),
})

const reasons = new Map([
  ['pds_recycle_bin','recycle_bin'],['same_order_duplicate','same_order_duplicate'],
  ['shared_content','shared_content'],['needs_review_capacity','capacity_limit'],
  ['needs_review_hidden_stage','hidden_stage'],['skipped_protected_admin_stage','admin_protected'],
  ['skipped_protected','admin_protected'],['skipped_existing_legacy_media','legacy_shipping_media'],
  ['legacy_shipping_media','legacy_shipping_media'],['source_moved','source_moved'],
  ['stage_guard','stage_guard'],['remote_failed','remote_failed'],
  ['download_forbidden','download_forbidden'],['pds_download_http_403','download_forbidden'],
  ['needs_review_version','version_conflict'],['needs_review_rework','rework'],
  ['receipt_changed','receipt_changed'],['invalid_media','invalid_media'],
  ['processing_failed','processing_failed'],['poll_timeout','poll_timeout'],
  ['busy_exhausted','busy_exhausted'],['output_too_large','output_too_large'],
  ['incomplete_replacement','incomplete_replacement'],
])

const URL_RE = /(?:https?|ftp):\/\/\S+/gi
const URL_QUERY_RE = /\?[^#\s]*=[^#\s]*/g
const EMAIL_RE = /[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi
const JWT_RE = /(?<![A-Za-z0-9])eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}(?:\.[A-Za-z0-9_-]*)?(?![A-Za-z0-9])/g
const SECRET_PREFIX_RE =
  /(?<![A-Za-z0-9])(?:(?:sk|pk|rk|ak)_(?:live|test|prod|dev)?[A-Za-z0-9_-]{8,}|(?:ghp|gho|ghu|ghs|glpat)_[A-Za-z0-9_-]{8,}|xox[baprs]-[A-Za-z0-9-]{8,}|(?:AKIA|ASIA)[0-9A-Z]{12,}|Bearer\s+[A-Za-z0-9._~+/-]{8,})/gi
const SECRET_KV_RE =
  /(?<![A-Za-z0-9])(?:(?:token|secret|apikey|api_key|access_key|auth_token|password|passwd|signature|jwt)[=:\s_-]|(?:sig|auth)[=:])[A-Za-z0-9._~+/-]{8,}/gi
const LONG_TOKEN_RE =
  /(?<![A-Za-z0-9])(?:[0-9a-f]{32,}|(?=[A-Za-z0-9]*[A-Za-z])(?=[A-Za-z0-9]*\d)[A-Za-z0-9]{32,})(?![A-Za-z0-9])/gi

// Preserve normal single filenames so ops can diagnose sync records, stripping path separators
// and control characters while redacting emails, credential-like tokens, and URL parameters.
export function displayName(name: string): string {
  if (typeof name !== 'string') return '[redacted]'
  let clean = name.normalize('NFKC').replace(/[\x00-\x1f\x7f]+/g, '').trim()
  if (!clean) return '[redacted]'
  clean = clean.replace(URL_RE, '[redacted]').replace(URL_QUERY_RE, '[redacted]')
  if (/[\\/]/.test(clean)) {
    const parts = clean.split(/[\\/]+/).filter(Boolean)
    clean = parts.pop() ?? ''
  }
  clean = clean
    .replace(EMAIL_RE, '[redacted]')
    .replace(JWT_RE, '[redacted]')
    .replace(SECRET_PREFIX_RE, '[redacted]')
    .replace(SECRET_KV_RE, '[redacted]')
    .replace(LONG_TOKEN_RE, '[redacted]')
    .trim()
  if (!clean || clean === '.' || clean === '..') return '[redacted]'
  return Array.from(clean).slice(0, 200).join('')
}

const skipped = "status IN ('skipped_protected','skipped_ineligible')"
const today = "date_trunc('day',now(),'Asia/Shanghai')"

// One snapshot for the counts and page. Only the page and its total use the status filter.
// Materialize keys, not file metadata, and resolve order IDs only for the requested page.
export async function readLogs(db:Pool,filters:z.infer<typeof logQuery>) {
  const {status,range,drive_id,stage,q,limit,offset} = filters
  const pattern = q ? '%'+q.replace(/[\\%_]/g,'\\$&')+'%' : null
  const {rows:[result]} = await db.query(`WITH filtered AS (
      SELECT drive_id,pds_file_id,updated_at,status,
        ($1='all' OR status=$1 OR ($1='skipped' AND ${skipped})) AS matches
      FROM d4u_pds_media_file
      WHERE updated_at <= now() AND updated_at >= CASE $2
        WHEN 'today' THEN ${today} WHEN '7d' THEN now()-interval '168 hours'
        WHEN '30d' THEN now()-interval '720 hours' ELSE '-infinity'::timestamptz END
        AND ($3='all' OR drive_id=$3) AND ($4='all' OR stage_bucket=$4)
        AND ($5::text IS NULL OR order_no ILIKE $5 OR original_name ILIKE $5)
    ), counts AS (
      SELECT count(*) FILTER (WHERE matches)::int AS page_total,
        count(*) FILTER (WHERE status='needs_review')::int AS needs_review,
        count(*) FILTER (WHERE status='failed')::int AS failed,
        count(*) FILTER (WHERE ${skipped})::int AS skipped,
        count(*) FILTER (WHERE status='committed' AND updated_at>=${today})::int AS committed_today,
        count(*) FILTER (WHERE status='committed')::int AS committed_in_range,
        count(*)::int AS total FROM filtered
    ), page AS (
      SELECT drive_id,pds_file_id FROM filtered WHERE matches
      ORDER BY updated_at DESC,pds_file_id,drive_id LIMIT $6 OFFSET $7
    ), details AS (
      SELECT f.drive_id,f.pds_file_id,f.order_no,o.order_id,f.stage_bucket,f.original_name,
        f.media_kind,f.bytes,f.width,f.height,f.duration_ms,f.status,f.last_error,f.version_hint,
        f.retries,f.source_created_at,f.source_updated_at,f.updated_at
      FROM page JOIN d4u_pds_media_file f USING(drive_id,pds_file_id)
      LEFT JOIN LATERAL (
        SELECT min(id) AS order_id FROM d4u_order
        WHERE deleted_at IS NULL AND upper(btrim(order_no))=upper(btrim(f.order_no))
        HAVING count(*)=1
      ) o ON true
    ), heartbeat AS (
      SELECT drive_id,CASE WHEN status IN ('idle','scanning','capped','failed') THEN status ELSE 'unknown' END status,
        last_scanned_at,scanned_count,committed_count,
        CASE WHEN last_error='scan_failed' THEN last_error WHEN last_error IS NOT NULL THEN 'unknown' END last_error,
        updated_at FROM d4u_pds_sync_state
    )
    SELECT counts.*, (SELECT json_agg(details ORDER BY updated_at DESC,pds_file_id,drive_id) FROM details) AS entries,
      (SELECT json_agg(heartbeat ORDER BY drive_id) FROM heartbeat) AS drives FROM counts`,
    [status,range,drive_id,stage,pattern,limit,offset])
  const {entries,drives,page_total:total,...summary} = result
  const rows = (entries ?? []).map(({last_error,original_name,...row}:Record<string,any>)=>({
    ...row,original_name:displayName(original_name),
    reason_code:reasons.get(last_error ?? row.status) ?? 'unknown',
  }))
  return {drives:drives ?? [],summary,rows,total,limit,offset}
}
