// AUTO-GENERATED from packages/*/src — DO NOT EDIT DIRECTLY
import * as z from 'zod'

// Shared by the CLI and the /admin/catalog-cli/site endpoints.
export const SITE_PUBLISH_AUDIT_COMMANDS = [
  'site.pull', 'site.preview', 'site.publish', 'site.rollback', 'site.status', 'site.releases', 'site.approve',
] as const
export type SitePublishAuditCommand = (typeof SITE_PUBLISH_AUDIT_COMMANDS)[number]

export const SITE_PUBLISH_MAX_ARCHIVE_BYTES = 20 * 1024 * 1024
export const SITE_PUBLISH_MAX_ARCHIVE_FILES = 2000

export const SITE_PREVIEW_STATUSES = ['queued', 'building', 'ready', 'failed'] as const
export const SITE_PREVIEW_STAGES = ['guardrail_check', 'astro_build', 'cf_deploy'] as const
export const SITE_APPROVAL_STATUSES = ['pending_approval', 'approved', 'rejected', 'published', 'expired'] as const
export type SitePreviewStatus = (typeof SITE_PREVIEW_STATUSES)[number]
export type SitePreviewStage = (typeof SITE_PREVIEW_STAGES)[number]
export type SiteApprovalStatus = (typeof SITE_APPROVAL_STATUSES)[number]

export const SITE_PUBLISH_ERROR_CODES = [
  'SITE_VERSION_CONFLICT',
  'SITE_GUARDRAIL_FAILED',
  'SITE_PREVIEW_EXPIRED',
  'SITE_PREVIEW_NOT_READY',
  'SITE_PERMISSION_DENIED',
  'SITE_APPROVAL_REQUIRED',
  'IDEMPOTENCY_CONFLICT',
  'CLI_UPGRADE_REQUIRED',
] as const
export type SitePublishErrorCode = (typeof SITE_PUBLISH_ERROR_CODES)[number]

export const SITE_GUARDRAIL_RULE_CODES = [
  'PROTECTED_PATH_MODIFIED',
  'FORBIDDEN_BACKDROP_BLUR',
  'FORBIDDEN_SENSITIVE_ROUTE',
  'INVALID_CROSS_REPO_IMPORT',
  'INVALID_LP_PAGE_SCHEMA',
  'MISSING_TRACKING_ANCHOR',
  'BROKEN_INTERNAL_LINK',
  'ARCHIVE_TOO_LARGE',
  'ARCHIVE_TOO_MANY_FILES',
  'INVALID_ARCHIVE_PATH',
  'ASTRO_CHECK_FAILED',
  'ASTRO_BUILD_FAILED',
] as const
export type SiteGuardrailRuleCode = (typeof SITE_GUARDRAIL_RULE_CODES)[number]

const text = z.string().regex(/\S/)
const id = z.string().regex(/^[\w.:-]{1,128}$/)
const count = z.int().nonnegative()
const archiveBytes = z.int().positive().max(SITE_PUBLISH_MAX_ARCHIVE_BYTES)
const sha256 = z.string().regex(/^[0-9a-f]{64}$/)
const instant = z.iso.datetime({ offset: true })
const url = z.url({ protocol: /^https?$/ })
const actorMode = z.enum(['human', 'ai_assisted'])

export const siteGuardrailViolationSchema = z.object({
  rule_code: z.enum(SITE_GUARDRAIL_RULE_CODES),
  file: text,
  line: z.int().positive().optional(),
  message: text,
  fix_hint: text.optional(),
})
export type SiteGuardrailViolation = z.infer<typeof siteGuardrailViolationSchema>

export const siteDiffSummarySchema = z.object({
  added_count: count,
  modified_count: count,
  deleted_count: count,
  files: z.array(z.object({ path: text, change: z.enum(['added', 'modified', 'deleted']) })),
})
export type SiteDiffSummary = z.infer<typeof siteDiffSummarySchema>

const currentRelease = {
  current_version: count,
  current_release_id: id,
  current_published_by: text,
  current_published_at: instant,
}
export const siteVersionConflictDetailsSchema = z.object({ base_version: count, ...currentRelease })
export type SiteVersionConflictDetails = z.infer<typeof siteVersionConflictDetailsSchema>

export const siteGuardrailFailedDetailsSchema = z.object({
  violations: z.array(siteGuardrailViolationSchema).min(1),
})
export type SiteGuardrailFailedDetails = z.infer<typeof siteGuardrailFailedDetailsSchema>

// Keep 409 and 422 details tied to their codes so the CLI can narrow them without a cast.
export const siteErrorBodySchema = z.discriminatedUnion('code', [
  z.object({ code: z.literal('SITE_VERSION_CONFLICT'), message: text, details: siteVersionConflictDetailsSchema.optional() }),
  z.object({ code: z.literal('SITE_GUARDRAIL_FAILED'), message: text, details: siteGuardrailFailedDetailsSchema.optional() }),
  z.object({
    code: z.enum(SITE_PUBLISH_ERROR_CODES).exclude(['SITE_VERSION_CONFLICT', 'SITE_GUARDRAIL_FAILED']),
    message: text,
    details: z.record(z.string(), z.unknown()).optional(),
  }),
])
export type SiteErrorBody = z.infer<typeof siteErrorBodySchema>

// GET /snapshot
export const siteSnapshotResponseSchema = z.object({
  base_version: count,
  release_id: id,
  sha256,
  archive_size_bytes: archiveBytes,
  download_url: url,
  expires_at: instant,
  editable_paths: z.array(text),
  protected_paths: z.array(text),
  guardrail_version: text,
  published_at: instant,
  published_by: text,
})
export type SiteSnapshotResponse = z.infer<typeof siteSnapshotResponseSchema>

// GET /status
export const siteStatusResponseSchema = z.object({
  ...currentRelease,
  pending_approval_count: count,
  active_preview_count: count,
  approval_mode: z.enum(['required', 'scoped']).default('required'),
  guardrail_version: text,
})
export type SiteStatusResponse = z.infer<typeof siteStatusResponseSchema>

// POST /previews/upload-url. The unpacker must independently enforce the actual limits.
export const sitePreviewUploadUrlRequestSchema = z.strictObject({
  base_version: count,
  sha256,
  size_bytes: archiveBytes,
  file_count: z.int().positive().max(SITE_PUBLISH_MAX_ARCHIVE_FILES),
  content_type: z.literal('application/gzip').default('application/gzip'),
})
export type SitePreviewUploadUrlRequest = z.infer<typeof sitePreviewUploadUrlRequestSchema>

export const sitePreviewUploadUrlResponseSchema = z.object({
  upload_id: id,
  upload_url: url,
  object_key: text,
  expires_at: instant,
  required_headers: z.record(z.string(), z.string()),
})
export type SitePreviewUploadUrlResponse = z.infer<typeof sitePreviewUploadUrlResponseSchema>

// POST /previews
export const siteCreatePreviewRequestSchema = z.strictObject({
  upload_id: id,
  base_version: count,
  sha256,
  scope: text.optional(),
  summary: text,
})
export type SiteCreatePreviewRequest = z.infer<typeof siteCreatePreviewRequestSchema>

const preview = {
  preview_id: id,
  status: z.enum(SITE_PREVIEW_STATUSES),
  stage: z.enum(SITE_PREVIEW_STAGES),
  base_version: count,
  created_at: instant,
}
export const siteCreatePreviewResponseSchema = z.object({ ...preview, poll_after_ms: count })
export type SiteCreatePreviewResponse = z.infer<typeof siteCreatePreviewResponseSchema>

// GET /previews/:preview_id
export const sitePreviewDetailResponseSchema = z.object({
  ...preview,
  sha256,
  summary: text,
  preview_url: url.optional(),
  expires_at: instant.optional(),
  cf_version_id: id.optional(),
  diff_summary: siteDiffSummarySchema.optional(),
  violations: z.array(siteGuardrailViolationSchema),
  build_log_tail: z.string().optional(),
  requested_by: text,
  actor_mode: actorMode,
  updated_at: instant,
})
export type SitePreviewDetailResponse = z.infer<typeof sitePreviewDetailResponseSchema>

// POST /publish submits an approval request. Clients cannot choose the approval policy.
export const sitePublishRequestSchema = z.strictObject({
  preview_id: id,
  base_version: count,
  release_note: text,
})
export type SitePublishRequest = z.infer<typeof sitePublishRequestSchema>

const approvalStatus = {
  approval_id: id,
  status: z.enum(SITE_APPROVAL_STATUSES),
  release_id: id.optional(),
}
const approval = {
  ...approvalStatus,
  preview_id: id,
  preview_url: url,
  base_version: count,
  diff_summary: siteDiffSummarySchema,
  requested_by: text,
  actor_mode: actorMode,
  created_at: instant,
}
export const sitePublishResponseSchema = z.object({ ...approval, approve_url: url.optional() })
export type SitePublishResponse = z.infer<typeof sitePublishResponseSchema>

// GET /approvals/:approval_id
export const siteApprovalDetailResponseSchema = z.object({
  ...approval,
  release_note: text,
  decided_by: text.optional(),
  decided_at: instant.optional(),
  decision_reason: text.optional(),
  updated_at: instant,
})
export type SiteApprovalDetailResponse = z.infer<typeof siteApprovalDetailResponseSchema>

// POST /approvals/:approval_id/decision
export const siteApprovalDecisionRequestSchema = z.strictObject({
  decision: z.enum(['approve', 'reject']),
  reason: text.optional(),
})
export type SiteApprovalDecisionRequest = z.infer<typeof siteApprovalDecisionRequestSchema>

export const siteApprovalDecisionResponseSchema = z.object({
  ...approvalStatus,
  version: count.optional(),
  cf_version_id: id.optional(),
})
export type SiteApprovalDecisionResponse = z.infer<typeof siteApprovalDecisionResponseSchema>

// GET /releases
const queryCount = z.union([count, z.string().regex(/^\d+$/).transform(Number).pipe(count)])
const limit = z.int().min(1).max(100)
export const siteReleasesQuerySchema = z.strictObject({
  limit: queryCount.pipe(limit).default(20),
  offset: queryCount.default(0),
})
export type SiteReleasesQuery = z.infer<typeof siteReleasesQuerySchema>

const release = {
  release_id: id,
  version: count,
  published_at: instant,
  actor: text,
  actor_mode: actorMode,
  cf_version_id: id.optional(),
}
export const siteReleaseSchema = z.object({
  ...release,
  approved_by: text.optional(),
  summary: text,
  git_backup_commit: text.optional(),
  rollback_from_release_id: id.optional(),
  is_current: z.boolean(),
})
export type SiteRelease = z.infer<typeof siteReleaseSchema>

export const siteReleasesResponseSchema = z.object({
  items: z.array(siteReleaseSchema),
  total: count,
  limit,
  offset: count,
})
export type SiteReleasesResponse = z.infer<typeof siteReleasesResponseSchema>

// POST /rollback
export const siteRollbackRequestSchema = z.strictObject({
  target_release_id: id,
  expected_current_version: count,
  reason: text,
})
export type SiteRollbackRequest = z.infer<typeof siteRollbackRequestSchema>

export const siteRollbackResponseSchema = z.object({ ...release, target_release_id: id })
export type SiteRollbackResponse = z.infer<typeof siteRollbackResponseSchema>
