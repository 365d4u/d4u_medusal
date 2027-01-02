import { randomUUID } from 'node:crypto'
import type { Pool, PoolClient, QueryResultRow } from 'pg'
import * as site from '../../shared/contracts/site-publish'
import { enqueueWebsiteJob, websiteTransaction } from '../../worker/enqueue'
import { cloudflareVersions, DeploymentRejected } from './cloudflare-versions'
import { sha256 } from './guardrails'
import { privateArchives, SiteUnavailable, urlTTL, type Archives } from './storage'

export type Actor = { id: string, mode: 'human' | 'ai_assisted', admin: boolean }
export type Write = { actor: Actor, key: string }
export class SiteError extends Error {
  constructor(readonly status: number, readonly code: site.SitePublishErrorCode, message: string, readonly details?: unknown) {
    super(message)
  }
}
const siteKey = 'default'
const until = () => new Date(Date.now() + urlTTL * 1000).toISOString()
const missing = (item: string) => new SiteError(404, 'SITE_PREVIEW_NOT_READY', item + ' not found')
const forbidden = () => new SiteError(403, 'SITE_PERMISSION_DENIED', 'Insufficient site permissions')
const expired = () => new SiteError(410, 'SITE_PREVIEW_EXPIRED', 'Preview or upload expired')
const approvalRequired = () => new SiteError(409, 'SITE_APPROVAL_REQUIRED', 'A pending approval is required')

// Project nullable PG columns to optional contract fields. Schemas strip internal keys and URLs.
function view(row: QueryResultRow) {
  return Object.fromEntries(Object.entries(row).filter(([, v]) => v != null).map(([k, v]) =>
    [k, v instanceof Date ? v.toISOString() : ['version', 'base_version', 'current_version'].includes(k) ? Number(v) : v]))
}
async function state(db: Pool | PoolClient, lock = false) {
  // Use a fresh READ COMMITTED snapshot for the join after waiting for a competing promotion.
  if (lock) await db.query('SELECT site_key FROM d4u_site_state WHERE site_key=$1 FOR UPDATE', [siteKey])
  const { rows: [s] } = await db.query(`SELECT s.*, r.actor current_published_by, r.published_at current_published_at,
      r.cf_version_id, r.snapshot_sha256, r.snapshot_object_key, r.snapshot_size_bytes
    FROM d4u_site_state s JOIN d4u_site_release r ON r.site_key=s.site_key AND r.release_id=s.current_release_id
      AND r.version=s.current_version AND r.is_current WHERE s.site_key=$1`, [siteKey])
  if (!s) throw new SiteUnavailable('Site baseline release is not configured')
  return s
}
function checkVersion(s: QueryResultRow, base: number) {
  if (Number(s.current_version) !== base)
    throw new SiteError(409, 'SITE_VERSION_CONFLICT', 'Pull the latest snapshot and rebase',
      site.siteVersionConflictDetailsSchema.parse({ ...view(s), base_version: base }))
}

async function ready(tx: PoolClient, s: QueryResultRow, id: string, base: number) {
  checkVersion(s, base)
  const { rows: [p] } = await tx.query(`SELECT p.*, u.size_bytes, p.expires_at <= clock_timestamp() expired
    FROM d4u_site_preview p JOIN d4u_site_upload u USING(site_key,upload_id)
    WHERE p.site_key=$1 AND p.preview_id=$2 FOR UPDATE OF p`, [siteKey, id])
  if (!p) throw missing('Preview')
  checkVersion(s, Number(p.base_version))
  if (p.expired) throw expired()
  if (p.violations_json.length)
    throw new SiteError(422, 'SITE_GUARDRAIL_FAILED', 'Preview failed guardrails', { violations: p.violations_json })
  if (p.status !== 'ready' || !p.cf_version_id || !p.preview_url || !p.bundle_object_key || !p.diff_summary_json)
    throw new SiteError(400, 'SITE_PREVIEW_NOT_READY', 'Preview is not ready')
  return p
}

type ReleaseInput = {
  actor: string, mode: string, summary: string, cfVersion: string, snapshot: string, hash: string, bytes: number,
  preview?: string, approval?: string, approver?: string, rollbackFrom?: string,
}
export type SiteDependencies = {
  archives?: () => Pick<Archives, 'upload' | 'download'>
  deploy?: ReturnType<typeof cloudflareVersions>['deployVersion']
  currentDeployment?: ReturnType<typeof cloudflareVersions>['currentDeployment']
}

export function siteService(pool: Pool, deps: SiteDependencies = {}) {
  const storage = deps.archives ?? privateArchives
  const deploy = deps.deploy ?? ((id: string, marker: string) => cloudflareVersions().deployVersion(id, marker))
  const current = deps.currentDeployment ?? (() => cloudflareVersions().currentDeployment())

  function identity(ctx: Write, action: string, input: unknown) {
    if (!/^[\x21-\x7e]{1,128}$/.test(ctx.key))
      throw new SiteError(400, 'IDEMPOTENCY_CONFLICT', 'A valid Idempotency-Key is required')
    // Inputs are strict contract outputs in canonical field order. Include the principal and path parameters.
    const hash = sha256(JSON.stringify([ctx.actor.id, ctx.actor.mode, input]))
    return { keys: [siteKey, action, ctx.key], hash }
  }

  async function write<T>(ctx: Write, action: string, input: unknown,
    run: (tx: PoolClient, s: QueryResultRow) => Promise<T>): Promise<T> {
    const { keys, hash } = identity(ctx, action, input)
    return websiteTransaction(pool, async tx => {
      const s = await state(tx, true)
      const { rows: [prior] } = await tx.query(`SELECT request_hash,response_body_json FROM d4u_site_idempotency
        WHERE site_key=$1 AND action=$2 AND idempotency_key=$3`, keys)
      if (prior) {
        if (prior.request_hash !== hash) throw new SiteError(409, 'IDEMPOTENCY_CONFLICT', 'Key reused with different input')
        return prior.response_body_json
      }
      if (action === 'decision') await ensureIdle(tx)
      const result = await run(tx, s)
      await tx.query(`INSERT INTO d4u_site_idempotency
        (site_key,action,idempotency_key,request_hash,response_status,response_body_json) VALUES ($1,$2,$3,$4,200,$5)`,
        [...keys, hash, JSON.stringify(result)])
      return result
    })
  }

  async function ensureIdle(tx: PoolClient) {
    const { rowCount } = await tx.query('SELECT 1 FROM d4u_site_idempotency WHERE site_key=$1 AND response_status=202', [siteKey])
    if (rowCount) throw new SiteUnavailable('A deployment needs reconciliation. Retry its original Idempotency-Key.')
  }

  async function release(tx: PoolClient, s: QueryResultRow, input: ReleaseInput, id: string, deployment: string) {
    await tx.query('UPDATE d4u_site_release SET is_current=false WHERE site_key=$1 AND is_current', [siteKey])
    const { rows: [row] } = await tx.query(`INSERT INTO d4u_site_release
      (site_key,release_id,version,preview_id,approval_id,snapshot_object_key,snapshot_sha256,snapshot_size_bytes,
       cf_version_id,summary,actor,actor_mode,approved_by,rollback_from_release_id,cf_deployment_id,is_current)
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,true) RETURNING *`,
      [siteKey, id, Number(s.current_version)+1, input.preview, input.approval, input.snapshot, input.hash,
        input.bytes, input.cfVersion, input.summary, input.actor, input.mode, input.approver, input.rollbackFrom, deployment])
    const item = site.siteReleaseSchema.parse(view(row))
    await tx.query(`UPDATE d4u_site_state SET current_release_id=$2,current_version=$3,updated_at=clock_timestamp()
      WHERE site_key=$1`, [siteKey, id, item.version])
    return item
  }

  // Reserve under the site lock BEFORE sending traffic. A crash cannot lose the release UUID or
  // allow another key to supersede this operation. On replay, the live annotation is the receipt.
  async function promote(ctx: Write, action: 'decision' | 'rollback', request: unknown,
    prepare: (tx: PoolClient, s: QueryResultRow) => Promise<ReleaseInput>,
    finish: (tx: PoolClient, item: site.SiteRelease) => Promise<site.SiteApprovalDecisionResponse | site.SiteRollbackResponse>) {
    const { keys, hash } = identity(ctx, action, request)
    const lookup = async (tx: PoolClient) => {
      const { rows: [prior] } = await tx.query(`SELECT * FROM d4u_site_idempotency
        WHERE site_key=$1 AND action=$2 AND idempotency_key=$3`, keys)
      if (prior && prior.request_hash !== hash)
        throw new SiteError(409, 'IDEMPOTENCY_CONFLICT', 'Key reused with different input')
      return prior
    }
    const reservation = await websiteTransaction(pool, async tx => {
      const s = await state(tx, true)
      const prior = await lookup(tx)
      if (prior) return prior
      await ensureIdle(tx)
      const input = await prepare(tx, s)
      if (!deps.deploy) cloudflareVersions() // Fail missing configuration before reserving the site.
      const intent = { id: randomUUID(), base: Number(s.current_version), input }
      await tx.query(`INSERT INTO d4u_site_idempotency
        (site_key,action,idempotency_key,request_hash,response_status,response_body_json) VALUES ($1,$2,$3,$4,202,$5)`,
        [...keys, hash, intent])
      return { response_status: 202, response_body_json: intent, fresh: true }
    })
    if (reservation.response_status === 200) return reservation.response_body_json
    const { id, base, input } = reservation.response_body_json as { id: string, base: number, input: ReleaseInput }
    const marker = 'site-release-' + id
    let deployment: string | undefined
    try {
      return await websiteTransaction(pool, async tx => {
        const s = await state(tx, true)
        const prior = await lookup(tx)
        if (prior?.response_status === 200) return prior.response_body_json
        if (!prior || prior.response_body_json.id !== id) throw new SiteUnavailable('Deployment intent changed')
        checkVersion(s, base)
        const receipt = prior.response_body_json.receipt
        if (!reservation.fresh || receipt) {
          const active = await current()
          if (active.marker === marker && active.version === input.cfVersion && (!receipt || receipt === active.id))
            deployment = active.id
          else if (active.version !== s.cf_version_id || active.marker === marker || receipt)
            throw new SiteUnavailable('Live deployment does not match the saved intent')
        }
        if (!deployment) {
          // Revalidate before a new external side effect, but allow reconciliation after preview expiry.
          try {
            const checked = await prepare(tx, s)
            if (checked.cfVersion !== input.cfVersion || checked.hash !== input.hash || checked.snapshot !== input.snapshot)
              throw new SiteError(409, 'SITE_APPROVAL_REQUIRED', 'Deployment target changed')
            deployment = await deploy(input.cfVersion, marker)
          } catch (error) {
            if (!(error instanceof SiteError || error instanceof DeploymentRejected)) throw error
            await tx.query('DELETE FROM d4u_site_idempotency WHERE site_key=$1 AND response_status=202', [siteKey])
            return error
          }
        }
        const item = await release(tx, s, input, id, deployment)
        const result = await finish(tx, item)
        await tx.query(`UPDATE d4u_site_idempotency SET response_status=200,response_body_json=$4
          WHERE site_key=$1 AND action=$2 AND idempotency_key=$3`, [...keys, result])
        return result
      })
    } catch (error) {
      if (!deployment) throw error
      // Even when PostgreSQL is offline, the confirmed deployment remains discoverable by marker.
      await pool.query(`UPDATE d4u_site_idempotency SET response_body_json=response_body_json || jsonb_build_object('receipt',$4::text)
        WHERE site_key=$1 AND action=$2 AND idempotency_key=$3 AND response_status=202`, [...keys, deployment]).catch(() => {})
      throw new SiteError(503, 'SITE_PREVIEW_NOT_READY', 'Traffic switched. Retry with the original Idempotency-Key.', {
        cf_version_id: input.cfVersion, cf_deployment_id: deployment, release_id: id,
      })
    }
  }

  return {
    async snapshot() {
      const s = await state(pool)
      return site.siteSnapshotResponseSchema.parse({
        base_version: Number(s.current_version), release_id: s.current_release_id, sha256: s.snapshot_sha256,
        archive_size_bytes: s.snapshot_size_bytes, expires_at: until(), editable_paths: s.editable_paths_json,
        protected_paths: s.protected_paths_json, guardrail_version: s.guardrail_version,
        published_by: s.current_published_by, published_at: s.current_published_at.toISOString(),
        download_url: await storage().download(s.snapshot_object_key),
      })
    },
    async status() {
      const s = await state(pool)
      const { rows: [counts] } = await pool.query(`SELECT
        (SELECT count(*)::int FROM d4u_site_approval a JOIN d4u_site_preview p USING(site_key,preview_id)
          WHERE a.site_key=$1 AND a.status='pending_approval' AND p.expires_at>now()) pending_approval_count,
        (SELECT count(*)::int FROM d4u_site_preview WHERE site_key=$1 AND status IN ('queued','building','ready')
          AND expires_at>now()) active_preview_count`, [siteKey])
      return site.siteStatusResponseSchema.parse({ ...view(s), ...counts })
    },
    upload(ctx: Write, req: site.SitePreviewUploadUrlRequest) {
      return write(ctx, 'upload', req, async (tx, s) => {
        checkVersion(s, req.base_version)
        const upload_id = randomUUID(), expires_at = until()
        const object_key = 'site/uploads/' + upload_id + '.tar.gz'
        const signed = await storage().upload(object_key, req.size_bytes, req.sha256)
        await tx.query(`INSERT INTO d4u_site_upload
          (site_key,upload_id,object_key,base_version,sha256,size_bytes,file_count,requested_by,actor_mode,expires_at)
          VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`, [siteKey, upload_id, object_key, req.base_version, req.sha256,
          req.size_bytes, req.file_count, ctx.actor.id, ctx.actor.mode, expires_at])
        return site.sitePreviewUploadUrlResponseSchema.parse({ upload_id, object_key, expires_at, ...signed })
      })
    },
    create(ctx: Write, req: site.SiteCreatePreviewRequest) {
      return write(ctx, 'preview', req, async (tx, s) => {
        checkVersion(s, req.base_version)
        const { rows: [u] } = await tx.query(`UPDATE d4u_site_upload SET status='consumed'
          WHERE site_key=$1 AND upload_id=$2 AND requested_by=$3 AND sha256=$4 AND base_version=$5 AND status='issued'
          RETURNING expires_at<=clock_timestamp() expired`, [siteKey, req.upload_id, ctx.actor.id, req.sha256, req.base_version])
        if (!u) throw missing('Matching unused upload')
        if (u.expired) throw expired()
        const preview_id = randomUUID()
        const { rows: [p] } = await tx.query(`INSERT INTO d4u_site_preview
          (site_key,preview_id,upload_id,base_version,sha256,scope,summary,requested_by,actor_mode,expires_at)
          VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,now()+interval '24 hours') RETURNING *`,
          [siteKey, preview_id, req.upload_id, req.base_version, req.sha256, req.scope, req.summary, ctx.actor.id, ctx.actor.mode])
        await enqueueWebsiteJob(tx, 'site.build_preview', { preview_id }, { jobKey: 'site.preview:' + preview_id, maxAttempts: 3 })
        return site.siteCreatePreviewResponseSchema.parse({ ...view(p), poll_after_ms: 1500 })
      })
    },
    async preview(id: string) {
      const { rows: [p] } = await pool.query('SELECT * FROM d4u_site_preview WHERE site_key=$1 AND preview_id=$2', [siteKey,id])
      if (!p) throw missing('Preview')
      return site.sitePreviewDetailResponseSchema.parse({ ...view(p), diff_summary: p.diff_summary_json ?? undefined,
        violations: p.violations_json })
    },
    publish(ctx: Write, req: site.SitePublishRequest) {
      return write(ctx, 'publish', req, async (tx, s) => {
        if (s.approval_mode !== 'required') throw new SiteError(403, 'SITE_APPROVAL_REQUIRED', 'Scoped publishing is disabled')
        const p = await ready(tx, s, req.preview_id, req.base_version)
        if (p.requested_by !== ctx.actor.id && !ctx.actor.admin) throw forbidden()
        const { rows: [a] } = await tx.query(`INSERT INTO d4u_site_approval
          (site_key,approval_id,preview_id,base_version,release_note,requested_by,actor_mode)
          VALUES ($1,$2,$3,$4,$5,$6,$7) ON CONFLICT DO NOTHING RETURNING *`,
          [siteKey, randomUUID(), req.preview_id, req.base_version, req.release_note, ctx.actor.id, ctx.actor.mode])
        if (!a) throw new SiteError(409, 'SITE_APPROVAL_REQUIRED', 'Approval already pending')
        return site.sitePublishResponseSchema.parse({ ...view(a), preview_url: p.preview_url, diff_summary: p.diff_summary_json })
      })
    },
    async approval(id: string) {
      const { rows: [a] } = await pool.query(`SELECT a.*,p.preview_url,p.diff_summary_json diff_summary,
        p.expires_at<=now() expired FROM d4u_site_approval a JOIN d4u_site_preview p USING(site_key,preview_id)
        WHERE a.site_key=$1 AND a.approval_id=$2`, [siteKey,id])
      if (!a) throw missing('Approval')
      if (a.expired && a.status === 'pending_approval') a.status = 'expired'
      return site.siteApprovalDetailResponseSchema.parse(view(a))
    },
    async decision(ctx: Write, id: string, req: site.SiteApprovalDecisionRequest) {
      if (!ctx.actor.admin) throw forbidden()
      const pending = async (tx: PoolClient) => {
        const { rows: [a] } = await tx.query(`SELECT * FROM d4u_site_approval
          WHERE site_key=$1 AND approval_id=$2 FOR UPDATE`, [siteKey,id])
        if (!a) throw missing('Approval')
        if (a.status !== 'pending_approval') throw approvalRequired()
        return a
      }
      const finish = async (tx: PoolClient, item?: site.SiteRelease) => {
        const status = item ? 'published' : 'rejected'
        await tx.query(`UPDATE d4u_site_approval SET status=$2,decided_by=$3,decided_at=clock_timestamp(),
          decision_reason=$4,release_id=$5,updated_at=clock_timestamp() WHERE approval_id=$1`,
          [id, status, ctx.actor.id, req.reason, item?.release_id])
        return site.siteApprovalDecisionResponseSchema.parse({ approval_id: id, status, release_id: item?.release_id,
          version: item?.version, cf_version_id: item?.cf_version_id })
      }
      if (req.decision === 'reject') return write(ctx, 'decision', [id, req], async tx => {
        await pending(tx)
        return finish(tx)
      })
      const result = await promote(ctx, 'decision', [id, req], async (tx, s) => {
        const a = await pending(tx)
        const p = await ready(tx, s, a.preview_id, Number(a.base_version))
        return { actor: a.requested_by, mode: a.actor_mode, summary: a.release_note, cfVersion: p.cf_version_id,
          snapshot: p.bundle_object_key, hash: p.sha256, bytes: p.size_bytes,
          preview: a.preview_id, approval: id, approver: ctx.actor.id }
      }, finish)
      if (result instanceof Error) throw result
      return result
    },
    async releases({ limit, offset }: site.SiteReleasesQuery) {
      const { rows } = await pool.query(`SELECT * FROM d4u_site_release WHERE site_key=$1
        ORDER BY version DESC LIMIT $2 OFFSET $3`, [siteKey,limit,offset])
      const { rows: [count] } = await pool.query('SELECT count(*)::int total FROM d4u_site_release WHERE site_key=$1', [siteKey])
      return site.siteReleasesResponseSchema.parse({ items: rows.map(view), total: count.total, limit, offset })
    },
    async rollback(ctx: Write, req: site.SiteRollbackRequest) {
      if (!ctx.actor.admin) throw forbidden()
      const result = await promote(ctx, 'rollback', req, async (tx, s) => {
        checkVersion(s, req.expected_current_version)
        const { rows: [r] } = await tx.query('SELECT * FROM d4u_site_release WHERE site_key=$1 AND release_id=$2',
          [siteKey, req.target_release_id])
        if (!r?.cf_version_id) throw missing('Deployable release')
        return { actor: ctx.actor.id, mode: ctx.actor.mode, summary: req.reason,
          cfVersion: r.cf_version_id, snapshot: r.snapshot_object_key, hash: r.snapshot_sha256,
          bytes: r.snapshot_size_bytes, rollbackFrom: s.current_release_id }
      }, async (_tx, item) => site.siteRollbackResponseSchema.parse({ ...item, target_release_id: req.target_release_id }))
      if (result instanceof Error) throw result
      return result
    },
  }
}
