import assert from 'node:assert/strict'
import test from 'node:test'
import {
  SITE_PUBLISH_MAX_ARCHIVE_BYTES,
  SITE_PUBLISH_MAX_ARCHIVE_FILES,
  siteApprovalDecisionRequestSchema,
  siteApprovalDecisionResponseSchema,
  siteApprovalDetailResponseSchema,
  siteCreatePreviewRequestSchema,
  siteCreatePreviewResponseSchema,
  siteErrorBodySchema,
  sitePreviewDetailResponseSchema,
  sitePreviewUploadUrlRequestSchema,
  sitePreviewUploadUrlResponseSchema,
  sitePublishRequestSchema,
  sitePublishResponseSchema,
  siteReleasesQuerySchema,
  siteReleasesResponseSchema,
  siteRollbackRequestSchema,
  siteRollbackResponseSchema,
  siteSnapshotResponseSchema,
  siteStatusResponseSchema,
} from '../src'

const now = '2027-01-02T08:00:00.000Z'
const expires_at = '2027-01-02T09:00:00.000Z'
const sha256 = 'ab09'.repeat(16)
const current = {
  current_version: 2, current_release_id: 'rel_2', current_published_by: 'editor', current_published_at: now,
}
const upload = { base_version: 0, sha256, size_bytes: 2048, file_count: 3 }
const preview = { preview_id: 'preview_2', base_version: 2, created_at: now }
const requester = { requested_by: 'editor', actor_mode: 'ai_assisted' }
const summary = 'Refresh homepage and summer landing page'
const preview_url = 'https://preview.example.test/'
const diff_summary = {
  added_count: 1, modified_count: 1, deleted_count: 1,
  files: [
    { path: 'src/pages/lp/summer.astro', change: 'added' },
    { path: 'src/pages/index.astro', change: 'modified' },
    { path: 'src/pages/lp/spring.astro', change: 'deleted' },
  ],
}

test('snapshot and status expose version, path policy and mandatory approval by default', () => {
  const snapshot = {
    base_version: 2, release_id: 'rel_2', sha256, archive_size_bytes: 2048,
    download_url: 'https://archive.example.test/snapshot.tar.gz?sig=test', expires_at,
    editable_paths: ['src/pages/lp/**', 'src/pages/index.astro'], protected_paths: ['astro.config.mjs'],
    guardrail_version: 'v1', published_at: now, published_by: 'editor',
  }
  assert.deepEqual(siteSnapshotResponseSchema.parse(snapshot), snapshot)
  assert(!siteSnapshotResponseSchema.safeParse({ ...snapshot, base_version: -1 }).success)
  const status = { ...current, pending_approval_count: 1, active_preview_count: 2, guardrail_version: 'v1' }
  assert.equal(siteStatusResponseSchema.parse(status).approval_mode, 'required')
  assert.equal(siteStatusResponseSchema.parse({ ...status, approval_mode: 'scoped' }).approval_mode, 'scoped')
  assert(!siteStatusResponseSchema.safeParse({ ...status, approval_mode: 'disabled' }).success)
})

test('gzip upload accepts the inclusive 20 MiB and 2000 file bounds and rejects oversized declarations', () => {
  assert.equal(SITE_PUBLISH_MAX_ARCHIVE_BYTES, 20 * 1024 * 1024)
  assert.equal(SITE_PUBLISH_MAX_ARCHIVE_FILES, 2000)
  const max = { ...upload, size_bytes: SITE_PUBLISH_MAX_ARCHIVE_BYTES, file_count: SITE_PUBLISH_MAX_ARCHIVE_FILES }
  assert.deepEqual(sitePreviewUploadUrlRequestSchema.parse(max), { ...max, content_type: 'application/gzip' })
  for (const invalid of [
    { size_bytes: max.size_bytes + 1 }, { file_count: max.file_count + 1 },
    { size_bytes: 0 }, { file_count: 0 }, { file_count: 1.5 }, { base_version: -1 },
    { content_type: 'application/zip' },
  ]) assert(!sitePreviewUploadUrlRequestSchema.safeParse({ ...upload, ...invalid }).success)
  const response = {
    upload_id: 'upload_1', upload_url: 'https://archive.example.test/upload', object_key: 'uploads/1.tar.gz',
    expires_at, required_headers: { 'Content-Type': 'application/gzip' },
  }
  assert.deepEqual(sitePreviewUploadUrlResponseSchema.parse(response), response)
})

test('preview creation and polling preserve the archive digest, stage, actor and diff', () => {
  const request = { upload_id: 'upload_1', base_version: 2, sha256, scope: 'lp/summer', summary }
  assert.deepEqual(siteCreatePreviewRequestSchema.parse(request), request)
  for (const bad of [sha256.toUpperCase(), sha256.slice(1), sha256 + 'a', 'g'.repeat(64)]) {
    assert(!sitePreviewUploadUrlRequestSchema.safeParse({ ...upload, sha256: bad }).success)
    assert(!siteCreatePreviewRequestSchema.safeParse({ ...request, sha256: bad }).success)
  }
  const queued = { ...preview, status: 'queued', stage: 'guardrail_check', poll_after_ms: 1000 }
  assert.deepEqual(siteCreatePreviewResponseSchema.parse(queued), queued)
  const ready = {
    ...preview, ...requester, status: 'ready', stage: 'cf_deploy', sha256, summary, preview_url, expires_at,
    cf_version_id: 'cf_1', diff_summary, violations: [], build_log_tail: 'Build completed', updated_at: now,
  }
  assert.deepEqual(sitePreviewDetailResponseSchema.parse(ready), ready)
  assert(!sitePreviewDetailResponseSchema.safeParse({ ...ready, stage: 'published' }).success)
})

test('publish submits for approval and decisions can return a published release', () => {
  const request = { preview_id: 'preview_2', base_version: 2, release_note: summary }
  assert.deepEqual(sitePublishRequestSchema.parse(request), request)
  assert(!sitePublishRequestSchema.safeParse({ ...request, approval_mode: 'scoped' }).success)
  const pending = {
    ...preview, ...requester, approval_id: 'approval_3', status: 'pending_approval', preview_url, diff_summary,
  }
  const response = { ...pending, approve_url: 'https://admin.example.test/approvals/3' }
  assert.deepEqual(sitePublishResponseSchema.parse(response), response)
  const detail = {
    ...pending, status: 'rejected', release_note: summary, decided_by: 'reviewer', decided_at: now,
    decision_reason: 'Update the CTA', updated_at: now,
  }
  assert.deepEqual(siteApprovalDetailResponseSchema.parse(detail), detail)
  siteApprovalDecisionRequestSchema.parse({ decision: 'reject', reason: detail.decision_reason })
  siteApprovalDecisionRequestSchema.parse({ decision: 'approve' })
  assert(!siteApprovalDecisionRequestSchema.safeParse({ decision: 'publish' }).success)
  const result = {
    approval_id: 'approval_4', status: 'published', release_id: 'rel_3', version: 3, cf_version_id: 'cf_3',
  }
  assert.deepEqual(siteApprovalDecisionResponseSchema.parse(result), result)
})

test('release history parses CLI pagination and rollback locks the current version', () => {
  assert.deepEqual(siteReleasesQuerySchema.parse({}), { limit: 20, offset: 0 })
  assert.deepEqual(siteReleasesQuerySchema.parse({ limit: '10', offset: '2' }), { limit: 10, offset: 2 })
  for (const invalid of [{ limit: 0 }, { limit: '101' }, { offset: -1 }, { offset: '' }, { offset: false }]) {
    assert(!siteReleasesQuerySchema.safeParse(invalid).success)
  }
  const release = { release_id: 'rel_3', version: 3, actor: 'editor', actor_mode: 'human', published_at: now }
  const page = {
    items: [{ ...release, summary, approved_by: 'reviewer', cf_version_id: 'cf_3', is_current: true }],
    total: 1, limit: 20, offset: 0,
  }
  assert.deepEqual(siteReleasesResponseSchema.parse(page), page)
  const rollback = { target_release_id: 'rel_2', expected_current_version: 3, reason: 'Restore previous copy' }
  assert.deepEqual(siteRollbackRequestSchema.parse(rollback), rollback)
  assert(!siteRollbackRequestSchema.safeParse({ ...rollback, expected_current_version: undefined }).success)
  const result = { ...release, release_id: 'rel_4', version: 4, target_release_id: 'rel_2' }
  assert.deepEqual(siteRollbackResponseSchema.parse(result), result)
})

test('409 conflicts and 422 guardrail failures validate details against the specific error code', () => {
  const conflict = {
    code: 'SITE_VERSION_CONFLICT', message: 'Pull the current snapshot', details: { base_version: 1, ...current },
  }
  const violation = {
    rule_code: 'PROTECTED_PATH_MODIFIED', file: 'astro.config.mjs', line: 2,
    message: 'Protected file changed', fix_hint: 'Restore the file from the snapshot',
  }
  const failed = {
    code: 'SITE_GUARDRAIL_FAILED', message: 'Guardrail failed', details: { violations: [violation] },
  }
  assert.deepEqual(siteErrorBodySchema.parse(conflict), conflict)
  assert.deepEqual(siteErrorBodySchema.parse(failed), failed)
  for (const { code, message } of [conflict, failed]) {
    assert.deepEqual(siteErrorBodySchema.parse({ code, message }), { code, message })
  }
  assert(!siteErrorBodySchema.safeParse({ ...failed, details: conflict.details }).success)
  assert(!siteErrorBodySchema.safeParse({ ...conflict, details: failed.details }).success)
  assert(!siteErrorBodySchema.safeParse({ ...conflict, details: { ...conflict.details, current_version: -1 } }).success)
  for (const invalid of [{ rule_code: 'UNKNOWN' }, { line: 0 }, { file: '' }]) {
    assert(!siteErrorBodySchema.safeParse({ ...failed, details: { violations: [{ ...violation, ...invalid }] } }).success)
  }
  siteErrorBodySchema.parse({ code: 'SITE_PERMISSION_DENIED', message: 'Approval permission required' })
  assert(!siteErrorBodySchema.safeParse({ code: 'UNKNOWN', message: 'Unknown' }).success)
})
