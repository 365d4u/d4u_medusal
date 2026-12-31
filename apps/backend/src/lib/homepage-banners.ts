import { createHash } from 'node:crypto'
import { isDeepStrictEqual } from 'node:util'
import {
  HomepageHeroSlideSchema, HomepageHeroSlidesSchema, computeNextHomepageBannerChangeAt,
  filterActiveHomepageHeroSlides,
} from '../shared/contracts/homepage-banners'
import { bad } from './store-management'

type Page = Record<string, unknown>
const object = (value: unknown): value is Page =>
  !!value && typeof value === 'object' && !Array.isArray(value)

function rows(page: unknown) {
  if (!object(page)) return undefined
  return object(page.data) && Object.hasOwn(page.data, 'slides') ? page.data.slides : page.slides
}

// The same legacy document must yield the same IDs on every instance, before its first save.
function identify(row: unknown, index: number) {
  if (!object(row) || (row.id != null && row.id !== '')) return row
  const hash = createHash('sha256').update(JSON.stringify([index, row])).digest('hex').slice(0, 24)
  return { ...row, id: 'hero_' + hash }
}

export function adminSlides(page: unknown) {
  const raw = rows(page)
  const result = HomepageHeroSlidesSchema.safeParse(Array.isArray(raw) ? raw.map(identify) : raw === undefined ? [] : raw)
  if (!result.success) {
    const issue = result.error.issues[0]
    throw bad('Invalid slides ' + issue.path.join('.') + ': ' + issue.message)
  }
  return result.data
}

export function setSlides(page: Page, slides: unknown) {
  if (!object(page.data)) return { ...page, slides }
  const { slides: _old, ...envelope } = page
  return { ...envelope, data: { ...page.data, slides } }
}

export function isSlidesOnlyPatch(patch: unknown) {
  if (!object(patch) || Object.keys(patch).length !== 1) return false
  return Object.hasOwn(patch, 'slides') ||
    (object(patch.data) && Object.keys(patch.data).length === 1 && Object.hasOwn(patch.data, 'slides'))
}

export function normalizeHomepage(page: Page, patch?: unknown) {
  if (object(patch) && object(patch.data) && Object.hasOwn(patch, 'slides') &&
    Object.hasOwn(patch.data, 'slides') && !isDeepStrictEqual(patch.slides, patch.data.slides))
    throw bad('Conflicting slides in homepage settings.')
  const source = rows(patch) === undefined ? page : patch
  return rows(source) === undefined ? page : setSlides(page, adminSlides(source))
}

export function publicBanners(page: unknown, nowMs: number, isLiveSale = false) {
  const raw = rows(page)
  // An invalid import must neither leak a hidden slide nor break unrelated homepage sections.
  const all = Array.isArray(raw) ? raw.flatMap((row, i) => {
    const result = HomepageHeroSlideSchema.safeParse(identify(row, i))
    return result.success ? [result.data] : []
  }) : []
  return {
    slides: filterActiveHomepageHeroSlides(all, nowMs, { isLiveSale }),
    server_now: new Date(nowMs).toISOString(),
    next_change_at: computeNextHomepageBannerChangeAt(all, nowMs),
    is_live_sale: isLiveSale,
  }
}
