// AUTO-GENERATED from packages/*/src — DO NOT EDIT DIRECTLY
import * as z from 'zod'

export const StoryPlacementSchema = z.enum(['high-custom','homepage'])
export type StoryPlacement = z.infer<typeof StoryPlacementSchema>
// Read requests have no body. The placement is a path parameter.
export type StoriesListRequest = Record<string,never>
export interface StoriesDetailRequest { placement:StoryPlacement }
export type StoriesHistoryRequest = StoriesDetailRequest
export type StoriesDiffRequest = StoriesDetailRequest
export type StoreStoriesRequest = StoriesDetailRequest
export const StoryIdSchema = z.string().regex(/^[a-z0-9][a-z0-9_-]{1,63}$/)
const text = z.string().trim().min(1)
const label = text.max(60)
const dimension = z.number().int().min(1).max(8192)
const localPath = z.string().max(2048).refine(value => {
  if (!/^\/(?!\/)/.test(value) || /[\s\\\x00-\x1f\x7f]/.test(value)) return false
  try {
    const decoded = decodeURIComponent(value.split(/[?#]/)[0])
    return !/^\/\//.test(decoded) && !/[\\%\x00-\x1f\x7f]/.test(decoded) &&
      new URL(value,'https://store.invalid').origin === 'https://store.invalid'
  } catch { return false }
}, 'Expected a site-relative path')
const media = (extension: string) => z.string().max(2048)
  .regex(/^https:\/\/img\.3654u\.top\/(?:test_)?c365\/(?:site-assets\/hot\/(?:v\d+|stories)|medusa\/stories)\/[a-zA-Z0-9_-][a-zA-Z0-9_.-]*$/)
  .endsWith(extension)
export const StoryVideoUrlSchema = media('.mp4')
export const StoryPosterUrlSchema = media('.webp')
export const StoryItemSchema = z.strictObject({
  id:StoryIdSchema, name:text.max(120), shortTitle:text.max(28), category:label,
  categoryUrl:localPath, tones:z.array(label).min(1), primaryTone:label,
  note:z.string().max(500).optional(), videoUrl:StoryVideoUrlSchema, posterUrl:StoryPosterUrlSchema,
  width:dimension, height:dimension, ratio:z.number().min(0.2).max(3),
  durationSec:z.number().nonnegative(), durationText:z.string().regex(/^\d+:[0-5]\d$/),
})
export type StoryItem = z.infer<typeof StoryItemSchema>
export const StoryItemsSchema = z.array(StoryItemSchema).superRefine((items,ctx) => {
  const ids = new Set<string>()
  items.forEach(({id},i) => {
    if (ids.has(id)) ctx.addIssue({ code:'custom', message:'Duplicate story id', path:[i,'id'] })
    ids.add(id)
  })
})

const count = z.number().int().nonnegative()
const version = z.number().int().positive()
const locks = { expected_revision:count, expected_live_version:version.nullable() }
export const StoriesValidateRequestSchema = z.strictObject({ items:StoryItemsSchema })
export const StoriesDraftRequestSchema = z.strictObject({ ...locks, items:StoryItemsSchema })
export const StoriesPrependRequestSchema = z.strictObject({
  items:StoryItemsSchema.min(1), dry_run:z.boolean().optional(), publish:z.boolean().optional(),
  idempotency_key:z.string().regex(/^[a-zA-Z0-9_.:-]{1,128}$/).optional(),
  expected_revision:count.optional(), expected_live_version:version.nullable().optional(),
})
export const StoriesRevokeRequestSchema = z.strictObject(locks)
export const StoriesPublishRequestSchema = z.strictObject(locks)
export const StoriesRollbackRequestSchema = z.strictObject({ ...locks, version })
export type StoriesValidateRequest = z.infer<typeof StoriesValidateRequestSchema>
export type StoriesDraftRequest = z.infer<typeof StoriesDraftRequestSchema>
export type StoriesPrependRequest = z.infer<typeof StoriesPrependRequestSchema>
export type StoriesRevokeRequest = z.infer<typeof StoriesRevokeRequestSchema>
export type StoriesPublishRequest = z.infer<typeof StoriesPublishRequestSchema>
export type StoriesRollbackRequest = z.infer<typeof StoriesRollbackRequestSchema>

export const StoriesMediaPrepareRequestSchema = z.discriminatedUnion('kind',[
  z.strictObject({ placement:StoryPlacementSchema, kind:z.literal('video'), content_type:z.literal('video/mp4'),
    content_length:z.number().int().min(12).max(50*1024**2) }),
  z.strictObject({ placement:StoryPlacementSchema, kind:z.literal('poster'), content_type:z.literal('image/webp'),
    content_length:z.number().int().min(12).max(10*1024**2) }),
])
export const StoriesMediaCompleteRequestSchema = z.strictObject({
  placement:StoryPlacementSchema, kind:z.enum(['video','poster']), upload_ticket:z.string().min(1).max(1024),
})
export type StoriesMediaPrepareRequest = z.infer<typeof StoriesMediaPrepareRequestSchema>
export type StoriesMediaCompleteRequest = z.infer<typeof StoriesMediaCompleteRequestSchema>
export interface StoriesMediaPrepareResponse {
  upload_url:string; method:'PUT'; headers:Record<string,string>; upload_ticket:string; expires_in_seconds:number
}
export interface StoriesMediaCompleteResponse {
  kind:'video'|'poster'; url:string; width:number; height:number
}
export type StoreStoriesResponse = { placement:StoryPlacement; items:StoryItem[] } & (
  { status:'published'; version:number; updated_at:string } |
  { status:'uninitialized'; version:null; updated_at:null }
)
export type StoriesDetailResponse = StoreStoriesResponse & {
  revision:number; draft:{ items:StoryItem[]; updated_at:string; updated_by:string } | null
  baseline_items:StoryItem[] | null
}
export interface StoriesListResponse {
  placements:Array<{ placement:StoryPlacement; status:StoreStoriesResponse['status']; version:number|null
    updated_at:string|null; count:number; draft_count:number|null; revision:number }>
}
export interface StoriesValidateResponse { valid:true; count:number; items:StoryItem[] }
export interface StoriesHistoryResponse {
  placement:StoryPlacement
  versions:Array<{ version:number; summary:string; count:number; published_at:string; published_by:string }>
}
export interface StoriesDiffResponse {
  placement:StoryPlacement; version:number|null; revision:number; has_draft:boolean
  added:string[]; removed:string[]; changed:string[]; before:string[]; after:string[]
}
export interface StoriesMutationResponse {
  placement:StoryPlacement; version:number|null; revision:number; count:number; summary:string
  revalidation?:'succeeded'|'degraded'|'disabled'
}
export interface StoriesPrependResponse extends StoriesMutationResponse {
  dry_run:boolean; publish:boolean; replayed:boolean; added:number; previous_count:number
  first_id:string; last_id:string; previous_first_id:string|null; previous_last_id:string|null; order_preserved:boolean
}
export type StoriesDraftResponse = StoriesMutationResponse
export type StoriesRevokeResponse = StoriesMutationResponse
export type StoriesPublishResponse = StoriesMutationResponse
export type StoriesRollbackResponse = StoriesMutationResponse
