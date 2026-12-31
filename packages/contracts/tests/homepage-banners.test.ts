import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  HomepageHeroSlideSchema as slide, HomepageHeroSlidesSchema, computeNextHomepageBannerChangeAt as next,
  filterActiveHomepageHeroSlides as active, resolveHomepageHeroSlideStatus as status,
} from '../src/homepage-banners'

const starts_at = '2027-01-01T01:30:00.000Z'
const ends_at = '2027-01-02T01:30:00.000Z'
const a = Date.parse(starts_at), b = Date.parse(ends_at)
const row = slide.parse({ id: 'a', starts_at, ends_at, pc_image_url: '/hero.webp' })

test('UTC boundaries include start, exclude end and honor manual override', () => {
  assert.equal(row.enabled, true)
  assert.equal(row.click_action, 'none')
  assert.deepEqual([a-1,a,b-1,b].map(t => status(row,t)), ['scheduled','live','live','ended'])
  const off = { ...row, enabled: false }
  for (const t of [a-1,a,b]) assert.equal(status(off,t), 'disabled')
  assert.equal(next([off],a-1), null)
  assert.equal(next([row],a-1), starts_at)
  assert.equal(next([row],a), ends_at)
  assert.equal(next([row],b), null)
  assert.equal(next([row,{ends_at:starts_at}],a-1), starts_at)
  assert.deepEqual(active([row],a-1), [])
  const live = { ...row, id:'b', show_during_live_sale:true }
  assert.deepEqual(active([row,live,off],a,{isLiveSale:true}), [live])
  assert.deepEqual(active([row,live,off],a), [row,live])
})

test('reject invalid windows, IDs, actions and unsafe media, infer legacy links', () => {
  for (const patch of [{ ends_at:starts_at },{ starts_at:ends_at },{ ends_at:'2026-01-01T00:00:00Z' },
    { starts_at:'2027-02-30T00:00:00Z' },{ id:' ' },{ enabled:0 },{ click_action:'link' },
    { click_action:'unknown' },{ video_url:'javascript:alert(1)' }])
    assert.equal(slide.safeParse({...row,...patch}).success,false)
  assert.equal(HomepageHeroSlidesSchema.safeParse([row,row]).success,false)
  for (const link_url of ['/contact#open-contact','#open-contact'])
    assert.equal(slide.parse({id:'a',link_url}).click_action,'contact_menu')
  assert.equal(slide.parse({id:'a',link_url:'/shop'}).click_action,'link')
})
