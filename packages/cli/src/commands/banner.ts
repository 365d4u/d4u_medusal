import { randomUUID } from 'node:crypto'
import { HomepageHeroSlideSchema, HomepageHeroSlidesSchema, resolveHomepageHeroSlideStatus, type HomepageHeroSlide } from '../../../contracts/src/homepage-banners'
import { bannerSlots, prepareBannerFile, uploadBannerFiles, type BannerMedia, type BannerSlot } from '../media/banner'
import { api, output } from '../runtime'

const fields = {
  'pc-image': 'pc_image_url', 'mobile-image': 'mobile_image_url', image: 'image_url',
  video: 'video_url', 'pc-video': 'pc_video_url', 'mobile-video': 'mobile_video_url',
  link: 'link_url', 'click-action': 'click_action', alt: 'alt', eyebrow: 'eyebrow',
  title: 'title', subtitle: 'subtitle', cta: 'cta_label',
} as const
const slots = Object.keys(bannerSlots) as BannerSlot[]
const files = [...slots.map(slot => slot + '-file'), 'no-compress']
const write = ['dry-run', 'revision']
const dates = ['starts-at', 'ends-at']
const schedule = [...dates, 'clear-start', 'clear-end']
const edit = [...write, ...files, ...Object.keys(fields), 'enabled', 'live-sale', 'position']
export const bannerFlags = {
  'banner upload': [...files, 'dry-run'],
  'banner list': [], 'banner add': [...edit, ...dates], 'banner update': [...edit, ...schedule],
  'banner schedule': [...write, ...schedule], 'banner enable': write, 'banner disable': write,
  'banner reorder': write, 'banner remove': write,
}

type Snapshot = { slides: HomepageHeroSlide[], server_now: string, revision: string }
type Options = Record<string, string | boolean | undefined>

function parseTime(value: string) {
  const iso = /^\d{4}-\d\d-\d\d \d\d:\d\d$/.test(value) ? value.replace(' ', 'T') + ':00+08:00' : value
  const match = /^(\d{4}-\d\d-\d\d)T(?:[01]\d|2[0-3]):[0-5]\d(?::[0-5]\d(?:\.\d{1,3})?)?(?:Z|[+-](?:[01]\d|2[0-3]):[0-5]\d)$/.exec(iso)
  if (!match || !Number.isFinite(Date.parse(iso)) || new Date(match[1]).toISOString().slice(0, 10) !== match[1])
    throw new Error('Expected ISO with Z/offset or Beijing YYYY-MM-DD HH:mm')
  return new Date(iso).toISOString()
}

function times(utc?: string | null) {
  if (!utc) return null
  const format = (timeZone: string) => new Intl.DateTimeFormat('sv-SE', {
    timeZone, dateStyle: 'short', timeStyle: 'medium',
  }).format(new Date(utc))
  return { utc, beijing: format('Asia/Shanghai'), new_york: format('America/New_York') }
}

function display(snapshot: Snapshot, dry_run = false, media: BannerMedia[] = []) {
  const slides = snapshot.slides.map((s, i) => ({
    ...s, position: i + 1, status: resolveHomepageHeroSlideStatus(s, Date.parse(snapshot.server_now)),
    start: times(s.starts_at), end: times(s.ends_at),
  }))
  const label = (time: ReturnType<typeof times>) => time
    ? time.utc + ' / 北京 ' + time.beijing + ' / America/New_York ' + time.new_york : '—'
  output({ ...snapshot, slides, dry_run, ...(media.length && { media }) }, () => {
    console.log(dry_run ? 'DRY RUN' : 'Homepage', 'revision', snapshot.revision, 'server_now', snapshot.server_now)
    for (const item of media) console.log(item.slot, item.url, item.strategy,
      item.before_bytes, '->', item.after_bytes, 'bytes', item.width + 'x' + item.height)
    for (const s of slides) {
      console.log(s.position, s.id, s.status, 'enabled=' + s.enabled, s.click_action, s.link_url ?? '',
        s.pc_image_url || s.image_url || '—', s.mobile_image_url || '—')
      console.log('  Start', label(s.start), '\n  End  ', label(s.end))
    }
  })
}

export async function bannerCommand(action: string, args: string[], options: Options) {
  if (args.length !== (['list', 'add', 'upload'].includes(action) ? 0 : 1)) throw new Error('Check banner arguments')
  const local = slots.flatMap(slot => {
    const flag = slot + '-file'
    const path = options[flag]
    if (path === undefined) return []
    if (typeof path !== 'string' || !path.trim()) throw new Error('--' + flag + ' requires a file path')
    const url = bannerSlots[slot]
    if (options[url] !== undefined) throw new Error('--' + flag + ' and --' + url + ' are mutually exclusive')
    return [{ slot, path }]
  })
  if (!local.length && (action === 'upload' || options['no-compress'])) throw new Error('Provide a local banner file')
  const patch: Record<string, unknown> = {}
  for (const [flag, key] of Object.entries(fields)) {
    const value = options[flag]
    if (value === undefined) continue
    if (key.endsWith('_url') && flag !== 'link' && value && !/^https:\/\//i.test(String(value)))
      throw new Error('--' + flag + ' requires an uploaded HTTPS URL')
    patch[key] = value
  }
  for (const [flag, key] of [['enabled','enabled'], ['live-sale','show_during_live_sale']]) {
    if (options[flag] === undefined) continue
    if (!['true', 'false'].includes(String(options[flag]))) throw new Error('--' + flag + ' expects true|false')
    patch[key] = options[flag] === 'true'
  }
  for (const name of ['start', 'end']) {
    const value = options[name + 's-at']
    const clear = options['clear-' + name]
    if (value !== undefined && clear) throw new Error('Conflicting ' + name + ' options')
    if (clear || value !== undefined) patch[name + 's_at'] = clear ? null : parseTime(String(value))
  }
  if (action === 'add' && !local.length && !Object.entries(patch).some(([k,v]) => /(?:image|video)_url$/.test(k) && v))
    throw new Error('Provide a banner image or video file or URL')
  if (['update', 'schedule'].includes(action) && !local.length && !Object.keys(patch).length && options.position === undefined)
    throw new Error('Provide changes')
  if (action === 'enable' || action === 'disable') patch.enabled = action === 'enable'

  // Finish every local encode before the first PUT. File previews also work without a login.
  const prepared = []
  for (const { slot, path } of local) prepared.push(await prepareBannerFile(slot, path, !!options['no-compress']))
  if (prepared.length && options['dry-run']) {
    const media = prepared.map(file => file.info)
    if (action === 'upload') return output({ dry_run: true, media })
    if (options.position !== undefined && !/^[1-9]\d*$/.test(String(options.position)))
      throw new Error('Invalid --position (1-based)')
    // An update can inherit its link from the current slide. Validate the merged slide on the live run.
    const preview = HomepageHeroSlideSchema.parse({ id: args[0] ?? 'new', ...patch,
      ...(action === 'update' && options['click-action'] === 'link' && options.link === undefined && { click_action: undefined }) })
    return output({ dry_run: true, action, id: args[0], revision: options.revision, position: options.position,
      patch, start: times(preview.starts_at), end: times(preview.ends_at), media })
  }
  const client = api()
  if (action === 'upload') return output({ dry_run: false, media: await uploadBannerFiles(client, prepared) })
  let media: BannerMedia[] = []
  // Read the exact values for read-modify-write. The generic read projection strips URL query strings.
  const current = await client.request<Snapshot>('banners')
  if (!current.revision || !Number.isFinite(Date.parse(current.server_now))) throw new Error('Invalid banner snapshot')
  if (options.revision !== undefined && current.revision !== options.revision) throw new Error('Revision changed. Reload banners.')
  let slides = HomepageHeroSlidesSchema.parse(current.slides)
  if (action === 'list') return display({ ...current, slides })
  if (action === 'reorder') {
    const ids = args[0].split(',').map(id => id.trim())
    const byId = new Map(slides.map(s => [s.id, s]))
    if (ids.length !== slides.length || new Set(ids).size !== ids.length || ids.some(id => !byId.has(id)))
      throw new Error('Include every banner ID exactly once')
    slides = ids.map(id => byId.get(id)!)
  } else {
    const index = action === 'add' ? slides.length : slides.findIndex(s => s.id === args[0])
    if (index < 0) throw new Error('Unknown banner ID')
    const [old] = slides.splice(index, 1)
    if (action !== 'remove') {
      const position = options.position ?? String(index + 1)
      if (!/^[1-9]\d*$/.test(String(position)) || Number(position) > slides.length + 1)
        throw new Error('Invalid --position (1-based)')
      const next: Record<string, unknown> = { ...(old ?? { id: 'hero_' + randomUUID() }), ...patch }
      if (options.link !== undefined && options['click-action'] === undefined) delete next.click_action
      const slide = HomepageHeroSlideSchema.parse(next)
      if (prepared.length) {
        media = await uploadBannerFiles(client, prepared)
        for (const item of media) slide[fields[bannerSlots[item.slot]]] = item.url
      }
      slides.splice(Number(position) - 1, 0, slide)
    }
  }
  if (options['dry-run']) return display({ ...current, slides }, true)
  display(await client.request<Snapshot>('banners', { revision: current.revision, slides }), false, media)
}
