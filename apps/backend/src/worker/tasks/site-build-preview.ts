import { randomUUID } from 'node:crypto'
import type { Pool } from 'pg'
import { buildAstro, BuildFailure } from '../../lib/site-publish/builder'
import { cloudflareVersions } from '../../lib/site-publish/cloudflare-versions'
import { checkGuardrails, GuardrailError, unpackArchive } from '../../lib/site-publish/guardrails'
import { privateArchives, SiteUnavailable, type Archives } from '../../lib/site-publish/storage'
import type { SitePreviewStage } from '../../shared/contracts/site-publish'

interface Dependencies {
  storage?: () => Pick<Archives, 'read' | 'snapshot'>
  build?: typeof buildAstro
  upload?: ReturnType<typeof cloudflareVersions>['uploadPreviewVersion']
}

export async function buildSitePreview(db: Pool, payload: unknown, deps: Dependencies = {}) {
  const id = (payload as { preview_id?: unknown } | null)?.preview_id
  if (typeof id !== 'string' || !/^[\w.:-]{1,128}$/.test(id) || Object.keys(payload as object).length !== 1)
    throw new Error('Invalid site preview job')
  // Graphile serializes delivery of a keyed job. On crash its retry can resume a building row.
  const { rows: [p] } = await db.query(`UPDATE d4u_site_preview p SET status='building',
      stage='guardrail_check', updated_at=now()
    FROM d4u_site_upload u JOIN d4u_site_state s USING(site_key)
      JOIN d4u_site_release r ON r.site_key=u.site_key AND r.version=u.base_version
    WHERE p.preview_id=$1 AND p.site_key=u.site_key AND p.upload_id=u.upload_id
      AND p.status IN ('queued','building') AND u.status='consumed'
    RETURNING p.sha256,p.expires_at,u.object_key,u.file_count,u.size_bytes,
      s.editable_paths_json,s.protected_paths_json,r.snapshot_object_key,r.snapshot_sha256,r.snapshot_size_bytes`, [id])
  if (!p) return
  const progress: { stage: SitePreviewStage } = { stage: 'guardrail_check' }
  try {
    if (p.expires_at <= new Date()) throw new SiteUnavailable('Preview expired')
    const storage = (deps.storage ?? privateArchives)()
    const body = await storage.read(p.object_key, p.size_bytes, p.sha256)
    const files = unpackArchive(body)
    if (files.size !== p.file_count) throw new GuardrailError([{
      file: 'archive', rule_code: 'INVALID_ARCHIVE_PATH', message: 'File count does not match upload registration',
    }])
    const baseline = unpackArchive(await storage.read(p.snapshot_object_key, p.snapshot_size_bytes, p.snapshot_sha256))
    const { diff, violations } = checkGuardrails(baseline, files, p.editable_paths_json, p.protected_paths_json)
    await db.query('UPDATE d4u_site_preview SET diff_summary_json=$2,updated_at=now() WHERE preview_id=$1', [id, diff])
    const { assets, modules, tail } = await (deps.build ?? buildAstro)(files, undefined, violations, async () => {
      progress.stage = 'astro_build'
      await db.query('UPDATE d4u_site_preview SET stage=$2,updated_at=now() WHERE preview_id=$1', [id, progress.stage])
    })
    if (violations.length) throw new GuardrailError(violations)
    progress.stage = 'cf_deploy'
    await db.query('UPDATE d4u_site_preview SET stage=$2,build_log_tail=$3,updated_at=now() WHERE preview_id=$1',
      [id, progress.stage, tail.slice(-4096)])
    const key = 'site/snapshots/' + randomUUID() + '.tar.gz'
    await storage.snapshot(key, body)
    const upload = deps.upload ?? cloudflareVersions().uploadPreviewVersion
    const result = await upload(assets, modules)
    await db.query(`UPDATE d4u_site_preview SET status='ready',preview_url=$2,cf_version_id=$3,
      bundle_object_key=$4,updated_at=now() WHERE preview_id=$1`, [id, result.preview_url, result.cf_version_id, key])
  } catch (error) {
    const violations = error instanceof GuardrailError ? error.violations : error instanceof BuildFailure || progress.stage === 'astro_build'
      ? [{ file: 'astro', rule_code: 'ASTRO_BUILD_FAILED', message: 'Astro build failed' }] : []
    const message = error instanceof GuardrailError || error instanceof BuildFailure || error instanceof SiteUnavailable
      ? error.message : 'Site preview failed during ' + progress.stage
    await db.query(`UPDATE d4u_site_preview SET status='failed',violations_json=$2,build_log_tail=$3,
      updated_at=now() WHERE preview_id=$1 AND status='building'`, [id, JSON.stringify(violations), message.slice(-4096)])
  }
}
