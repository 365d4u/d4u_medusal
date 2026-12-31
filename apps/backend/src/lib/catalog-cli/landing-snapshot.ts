import type { MedusaContainer } from '@medusajs/framework/types'
import type { LandingPageDraftInput, LandingValidationResult, LandingResolvedBlock, LandingDraftMetadata,
  LandingPreviewSnapshotResponse, CatalogProductSummary } from '../../shared/contracts'
import { LANDING_SNAPSHOT_TTL_SECONDS, LANDING_WATERFALL_MAX_PAGE, validateLandingDraftStructure } from '../../shared/contracts'
import type LandingService from '../../modules/landing/service'
import { active, LandingError, landingService, type Draft } from '../../modules/landing/service'
import { sha256 } from '../../modules/payment-shared/security'
import { catalogList, identifier, integer, invalid, landingContext, sortOrder, storefrontConfig,
  storefrontUrl, type LandingContext } from './landing-catalog'

export function metadata({ draft_json, ...draft }: Draft): LandingDraftMetadata {
  return { ...draft, preview_url: storefrontUrl() + '/preview/landing/' + encodeURIComponent(draft.draft_id) }
}

export function waterfallQuery(input: Record<string,unknown>) {
  const { waterfall_page: page, waterfall_limit: limit, waterfall_sort: sort,
    waterfall_category_id: category, waterfall_tag_id: tag, ...extra } = input
  if (Object.keys(extra).length) invalid()
  return {
    page: page === undefined ? 1 : integer(page,1,LANDING_WATERFALL_MAX_PAGE),
    limit: limit === undefined ? undefined : integer(limit,4,48),
    sort: sort === undefined ? undefined : sortOrder(sort),
    category: category === undefined ? undefined : identifier(category),
    tag: tag === undefined ? undefined : identifier(tag),
  }
}

type Options = ReturnType<typeof waterfallQuery>
export async function resolveBlocks(ctx: LandingContext, input: LandingPageDraftInput, query: Options,
  validation?: LandingValidationResult) {
  const above = new Set<string>()
  const blocks: LandingResolvedBlock[] = []
  for (const [i,block] of input.blocks.entries()) {
    const path = 'blocks[' + i + ']'
    const title = block.title
    if (block.type === 'stories') {
      const limit = block.limit ?? 6
      // Validate even explicit entries beyond the initial display limit.
      const response = await catalogList(ctx,{ ...block,offset:0,
        limit: validation ? block.handles?.length ?? block.ids?.length ?? limit : limit })
      const items = response.products.slice(0,limit)
      for (const item of items) if ('href' in item) above.add(item.id)
      blocks.push({ type:'stories',title,items })
      response.products.forEach((item,j) => {
        if (item.availability_status !== 'available') validation?.warnings.push({
          path: path + (block.handles ? '.handles[' + j + ']' : block.ids ? '.ids[' + j + ']' : ''),
          code: item.availability_status.toUpperCase(), message: item.unavailable_reason ?? 'Unavailable product',
          suggestion: 'Replace the product or keep the unavailable notice.',
        })
      })
    } else {
      const enable_filters = block.enable_filters ?? true
      const limit = query.limit ?? block.limit ?? 24
      const sort = (enable_filters && query.sort) || block.sort || (block.new_arrivals ? 'date' : 'featured')
      const excluded_ids = block.deduplicate_above === false ? [] : [...above]
      const result = await catalogList(ctx,{ ...block,sort,limit,offset:(query.page-1)*limit,excluded:excluded_ids,
        filterCategory: enable_filters ? query.category : undefined, filterTag: enable_filters ? query.tag : undefined })
      const products = result.products.filter((p): p is CatalogProductSummary => 'href' in p)
      blocks.push({ type:'waterfall',title,products,total_count:result.count,page:query.page,limit,sort,
        excluded_ids,enable_filters,filters:result.filters! })
    }
    if (validation) {
      const resolved = blocks[i]
      const products = resolved.type==='stories' ? resolved.items : resolved.products
      if (!products.length) validation.warnings.push({ path,code:'EMPTY_SELECTION',message:'No matching products',
        suggestion:'Choose a published category, collection or product in this channel.' })
      products.forEach((item,j) => {
        if (!('href' in item)) return
        if (item.href !== '/product/' + encodeURIComponent(item.handle))
          validation.errors.push({ path,code:'INVALID_LINK',message:'Unsafe product link',suggestion:'Replace the product.' })
        if (!item.image && !item.cover_video_url) validation.warnings.push({
          path,code:'MISSING_MEDIA',message:'Missing public media for item ' + (j+1),suggestion:'Provide a storefront image or cover video.' })
      })
    }
  }
  return blocks
}

export async function validateLanding(scope: MedusaContainer, draft: unknown) {
  const result = validateLandingDraftStructure(draft)
  if (result.valid) {
    await resolveBlocks(await landingContext(scope),draft as LandingPageDraftInput,waterfallQuery({}),result)
    result.valid = !result.errors.length
  }
  return result
}

type Data = Pick<LandingPreviewSnapshotResponse,'blocks' | 'config'>
interface Entry { data: Data; asOf: number; digest: string }
const freshMs = LANDING_SNAPSHOT_TTL_SECONDS * 1000

// Entries outlive their freshness window only to support stale-on-error. Bound memory even for arbitrary filters.
export class LandingSnapshots {
  private entries = new Map<string,Entry>()
  private flights = new Map<string,Promise<Entry>>()
  private delivered = new Map<string,{ entry: Entry; productRevision: number }>()
  constructor(private now = () => Date.now()) {}

  private remember<T>(map: Map<string,T>, key: string, value: T) {
    map.delete(key)
    map.set(key,value)
    if (map.size > 128) map.delete(map.keys().next().value!)
  }

  async get(service: LandingService, draft: Draft, key: string, load: () => Promise<Data>, force = false) {
    active(draft)
    const instance = [draft.draft_id,draft.revision,key].join(':')
    const previous = this.delivered.get(instance)
    const cached = this.entries.get(key) ?? previous?.entry
    const hit = !force && cached && previous?.entry === cached && previous.productRevision === draft.product_revision &&
      this.now() - cached.asOf < freshMs
    let entry = cached
    let stale = false
    if (!hit && (force || !cached || this.now()-cached.asOf >= freshMs ||
        (previous && previous.productRevision !== draft.product_revision))) {
      let flight = this.flights.get(key)
      if (!flight) {
        flight = load().then(data => {
          const fresh = { data, asOf:this.now(),digest:sha256(JSON.stringify(data)) }
          this.remember(this.entries,key,fresh)
          return fresh
        }).finally(() => this.flights.delete(key))
        this.flights.set(key,flight)
      }
      try { entry = await flight }
      catch (error) {
        if (force || !cached || (error instanceof LandingError && error.status < 500)) throw error
        stale = true
      }
    }
    if (!entry) throw new LandingError(503,'SNAPSHOT_UNAVAILABLE')
    if (!hit && !stale) {
      const changed = force || (!!previous && entry.digest !== previous.entry.digest)
      draft = await service.refreshProductRevision(draft,changed,new Date(entry.asOf))
      this.remember(this.delivered,instance,{ entry,productRevision:draft.product_revision })
    }
    const data_as_of = new Date(entry.asOf).toISOString()
    const response: LandingPreviewSnapshotResponse = {
      ...entry.data,draft:{ ...metadata(draft),data_as_of },title:draft.draft_json.title,description:draft.draft_json.description,
      etag:'"' + draft.revision + ':' + draft.product_revision + '"',data_as_of,stale,
      stale_over_60s:stale && this.now()-entry.asOf > 60_000,stale_reason:stale ? 'CATALOG_UNAVAILABLE' : null,
    }
    return { response,hit:!!hit }
  }
}

const snapshots = new LandingSnapshots()
export async function landingSnapshot(scope: MedusaContainer, draft: Draft, query: Options, force = false, channels?: string[]) {
  const ctx = await landingContext(scope)
  if (channels && !channels.includes(ctx.channel)) throw new LandingError(403,'LANDING_CHANNEL_FORBIDDEN')
  const key = sha256(JSON.stringify([draft.site_key,ctx.channel,ctx.region,ctx.currency,draft.draft_json.blocks,query]))
  return snapshots.get(landingService(scope),draft,key,async () => {
    const [blocks,config] = await Promise.all([resolveBlocks(ctx,draft.draft_json,query),storefrontConfig(ctx)])
    return { blocks,config }
  },force)
}
