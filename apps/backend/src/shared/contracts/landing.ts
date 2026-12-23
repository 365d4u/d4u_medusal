// AUTO-GENERATED from packages/*/src — DO NOT EDIT DIRECTLY
import type { CatalogProductCard, CatalogProductDetail, CatalogRegion } from './storefront'

export const LANDING_SCHEMA_VERSION = 1
export const LANDING_PREVIEW_HEADERS = {
  internal: 'X-D4U-Landing-Preview-Internal-Secret',
  session: 'X-D4U-Landing-Preview-Session',
  expires: 'X-D4U-Landing-Session-Expires-At',
} as const
export const LANDING_CODE_TTL_SECONDS = 60
export const LANDING_SESSION_TTL_SECONDS = 300
export const LANDING_SNAPSHOT_TTL_SECONDS = 42
export const LANDING_WATERFALL_MAX_PAGE = 100_000
export const LANDING_SORTS = ['featured', 'date', 'price_asc', 'price_desc'] as const
export type LandingSort = typeof LANDING_SORTS[number]

export interface StorefrontConfigResponse {
  site_key: string
  region: Pick<CatalogRegion, 'id' | 'name'>
  currency_code: string
  locale: string
  storefront_url: string
  frontend_version: string
  navigation: { links: { label: string; href: string }[]; announcements: { text: string; href: string | null }[] }
  brand: { colors: Record<string,string>; fonts: Record<string,string> }
  components: typeof LANDING_COMPONENTS
}

export type CatalogAvailability = 'available' | 'out_of_stock' | 'unpublished' | 'channel_unavailable' | 'not_found'
export interface CatalogProductSummary extends Pick<CatalogProductCard, 'id' | 'handle' | 'title' | 'subtitle' |
  'hover_image' | 'currency_code' | 'in_stock' | 'is_ready_to_ship' | 'requires_quote' | 'custom_pricing'> {
  href: string
  image: string | null
  image_width: number | null
  image_height: number | null
  cover_video_url: string | null
  cover_video_width: number | null
  cover_video_height: number | null
  detail_video_url: string | null
  detail_video_width: number | null
  detail_video_height: number | null
  media: CatalogProductDetail['media']
  categories: { id: string; handle: string; name: string }[]
  tags: { id: string; value: string }[]
  collections: { id: string; handle: string; title: string }[]
  price_cents: number | null
  compare_at_price_cents: number | null
  has_from_prefix: boolean
  availability_status: CatalogAvailability
  unavailable_reason: string | null
}
// Never disclose titles, URLs, media or the other identifier of a private product.
export interface CatalogUnavailableItem {
  id?: string
  handle?: string
  availability_status: Exclude<CatalogAvailability, 'available'>
  unavailable_reason: string
}
export type CatalogSelectionItem = CatalogProductSummary | CatalogUnavailableItem
export interface CatalogListQuery {
  ids?: string[]
  handles?: string[]
  q?: string
  category_id?: string
  category_handle?: string
  tag_ids?: string[]
  collection_id?: string
  new_arrivals?: boolean
  sort?: LandingSort
  limit?: number
  offset?: number
}
export interface CatalogListResponse {
  products: CatalogSelectionItem[]
  count: number
  limit: number
  offset: number
  unavailable_items: CatalogUnavailableItem[]
}
export interface CatalogGetResponse { product: CatalogSelectionItem }

export interface LandingStoriesBlock {
  type: 'stories'
  title?: string
  handles?: string[]
  ids?: string[]
  collection_id?: string
  category_id?: string
  limit?: number
}
export interface LandingWaterfallBlock {
  type: 'waterfall'
  title?: string
  category_id?: string
  category_handle?: string
  tag_ids?: string[]
  collection_id?: string
  new_arrivals?: boolean
  sort?: LandingSort
  limit?: number
  deduplicate_above?: boolean
  enable_filters?: boolean
}
export interface LandingPageDraftInput {
  key: string
  site_key?: string
  title?: string
  description?: string
  blocks: (LandingStoriesBlock | LandingWaterfallBlock)[]
}
export interface LandingIssue { path: string; code: string; message: string; suggestion: string }
export interface LandingValidationResult { valid: boolean; errors: LandingIssue[]; warnings: LandingIssue[] }
export interface LandingDraftMetadata {
  draft_id: string
  site_key: string
  page_key: string
  created_by: string
  created_by_name: string | null
  updated_by: string
  updated_by_name: string | null
  revision: number
  product_revision: number
  schema_version: number
  preview_url: string
  expires_at: string
  revoked_at: string | null
  data_as_of: string
  status: 'active' | 'expired' | 'revoked'
}
export interface LandingRevisionConflictError extends Pick<LandingDraftMetadata,
  'draft_id' | 'updated_by' | 'updated_by_name' | 'expires_at' | 'revoked_at'> {
  code: 'REVISION_CONFLICT'
  expected_revision: number | null
  current_revision: number
  message: string
  suggestion: string
}
export interface LandingPreviewRequest { draft: LandingPageDraftInput; draft_id?: string; revision?: number }
export interface LandingPreviewResponse extends LandingDraftMetadata { warnings: LandingIssue[] }
export interface LandingGetResponse extends LandingDraftMetadata { draft: LandingPageDraftInput }
export interface LandingSchemaResponse {
  schema_version: number
  schema: typeof LANDING_DRAFT_SCHEMA
  components: typeof LANDING_COMPONENTS
}
export interface LandingHandoffRequest { draft_id: string }
export interface LandingHandoffResponse { code: string; expires_in_seconds: number }
export interface LandingExchangeRequest { code: string }
export interface LandingExchangeResponse { draft_id: string; preview_token: string; expires_at: string }
export interface LandingPreviewQuery {
  waterfall_page?: number
  waterfall_limit?: number
  waterfall_sort?: LandingSort
  waterfall_category_id?: string
  waterfall_tag_id?: string
}
export interface LandingFilters extends Pick<CatalogProductSummary,'categories' | 'tags'> { sorts: readonly LandingSort[] }
export type LandingResolvedBlock =
  | { type: 'stories'; title?: string; items: CatalogSelectionItem[] }
  | { type: 'waterfall'; title?: string; products: CatalogProductSummary[]; total_count: number; page: number
      limit: number; excluded_ids: string[]; filters: LandingFilters; enable_filters: boolean; sort: LandingSort }
export interface LandingPreviewSnapshotResponse {
  draft: LandingDraftMetadata
  title?: string
  description?: string
  config: StorefrontConfigResponse
  etag: string
  data_as_of: string
  stale: boolean
  stale_over_60s: boolean
  stale_reason: string | null
  blocks: LandingResolvedBlock[]
}

const schemes = ['javascript','vbscript','http','https','data','file','ftp']
  .map(word => [...word].map(c => '[' + c + c.toUpperCase() + ']').join('')).join('|')
const unsafe = new RegExp(String.raw`[<>\\\x00-\x1f\x7f]|//|(?:${schemes})\s*:|\b[oO][nN][a-zA-Z]+\s*=`)
const plain = (maxLength: number, description: string) => ({
  type: 'string', maxLength, not: { pattern: unsafe.source }, description,
})
export const LANDING_REFERENCE = /^[\p{L}\p{N}_][\p{L}\p{N}_.-]{0,254}$/u
const ref = { type: 'string', pattern: LANDING_REFERENCE.source, description: 'Store identifier or handle' }
const refs = (description: string) => ({ type: 'array', items: ref, minItems: 1, maxItems: 100, description })
const title = plain(120, 'Plain text heading')
const common = { title, collection_id: ref, category_id: ref }
const stories = {
  type: { const: 'stories' }, ...common, handles: refs('Product handles in display order'), ids: refs('Product IDs in display order'),
  limit: { type: 'integer', minimum: 1, maximum: 12, default: 6, description: 'Number of stories' },
}
const waterfall = {
  type: { const: 'waterfall' }, ...common, category_handle: ref, tag_ids: refs('Match any selected tag'),
  new_arrivals: { type: 'boolean', default: false, description: 'Only fresh arrivals' },
  sort: { type: 'string', enum: LANDING_SORTS, default: 'featured', description: 'Product order' },
  limit: { type: 'integer', minimum: 4, maximum: 48, default: 24, description: 'Products per page' },
  deduplicate_above: { type: 'boolean', default: true, description: 'Exclude preceding story products' },
  enable_filters: { type: 'boolean', default: true, description: 'Allow interactive filters' },
}
export const LANDING_COMPONENTS = [
  { type: 'stories', description: 'Ordered product stories', fields: stories },
  { type: 'waterfall', description: 'Paginated product grid', fields: waterfall },
] as const
const object = (properties: Record<string, unknown>, required: string[]) =>
  ({ type: 'object', additionalProperties: false, properties, required })
const fields = {
  key: { type: 'string', pattern: '^[a-z0-9][a-z0-9_-]{1,63}$', description: '2–64 lowercase letters, digits, underscores or hyphens' },
  site_key: { type: 'string', const: 'www', default: 'www', description: 'Current storefront' },
  title, description: plain(300, 'Plain text page description'),
}
export const LANDING_DRAFT_SCHEMA = {
  $schema: 'http://json-schema.org/draft-07/schema#',
  ...object({ ...fields, blocks: { type: 'array', minItems: 1, maxItems: 12, items: { oneOf: [
    { ...object(stories, ['type']), not: { required: ['ids','handles'] } }, object(waterfall, ['type']),
  ] } } }, ['key','blocks']),
}
export function landingDraftJsonSchema() { return LANDING_DRAFT_SCHEMA }

interface Rule {
  type?: string; const?: string; enum?: readonly string[]; pattern?: string; maxLength?: number
  minimum?: number; maximum?: number; items?: Rule; minItems?: number; maxItems?: number; description?: string
}
function record(value: unknown): value is Record<string,unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value)
}

export function validateLandingDraftStructure(input: unknown): LandingValidationResult {
  const errors: LandingIssue[] = []
  const fail = (path: string, code: string, message: string, suggestion: string) =>
    errors.push({ path, code, message, suggestion })
  function check(value: unknown, rule: Rule, path: string) {
    if (rule.items && Array.isArray(value) && value.length >= rule.minItems! && value.length <= rule.maxItems!) {
      value.forEach((v,i) => check(v, rule.items!, path + '[' + i + ']'))
      return
    }
    if (rule.type === 'boolean' && typeof value === 'boolean') return
    if (rule.type === 'integer' && typeof value === 'number' && Number.isInteger(value) &&
        value >= rule.minimum! && value <= rule.maximum!) return
    if (typeof value === 'string' && (rule.type === 'string' || rule.const) &&
        (!rule.const || value === rule.const) && (!rule.enum || rule.enum.includes(value)) &&
        (!rule.pattern || new RegExp(rule.pattern,'u').test(value)) &&
        (!rule.maxLength || ([...value].length <= rule.maxLength && !unsafe.test(value)))) return
    const suggestion = rule.minimum ? 'Use an integer from ' + rule.minimum + ' to ' + rule.maximum
      : rule.maxLength ? 'Use plain text without markup or URLs, up to ' + rule.maxLength + ' characters'
      : rule.items ? 'Specify between ' + rule.minItems + ' and ' + rule.maxItems + ' identifiers'
      : rule.type === 'boolean' ? 'Use true or false'
      : rule.const ? 'Use ' + rule.const
      : rule.enum ? 'Choose ' + rule.enum.join(', ') : rule.description ?? 'Use a supported block type'
    fail(path, 'INVALID_FIELD', 'Invalid field value', suggestion)
  }
  function inspect(data: Record<string,unknown>, rules: Record<string,Rule>, path: string) {
    for (const key of Object.keys(data).sort()) {
      if (Object.prototype.hasOwnProperty.call(rules,key)) check(data[key],rules[key],path + key)
      else fail(path + key, 'UNKNOWN_FIELD', 'Unknown field', 'Remove this field')
    }
  }
  if (!record(input)) fail('$','INVALID_DRAFT','Expected an object','Provide a page key and blocks')
  else {
    const { blocks, ...rest } = input
    inspect(rest,fields,'')
    if (!('key' in rest)) fail('key','REQUIRED','Page key missing','Add a page key')
    if (!Array.isArray(blocks) || !blocks.length || blocks.length > 12)
      fail('blocks','INVALID_BLOCKS','Invalid blocks','Provide 1–12 blocks')
    else blocks.forEach((block,i) => {
      const path = 'blocks[' + i + '].'
      if (!record(block) || (block.type !== 'stories' && block.type !== 'waterfall'))
        fail(path + 'type','UNKNOWN_BLOCK','Unknown block','Choose stories or waterfall')
      else {
        inspect(block,block.type === 'stories' ? stories : waterfall,path)
        if (block.ids && block.handles) fail(path + 'handles','AMBIGUOUS_SELECTION','Conflicting selectors','Use ids or handles')
      }
    })
  }
  return { valid: !errors.length, errors, warnings: [] }
}
