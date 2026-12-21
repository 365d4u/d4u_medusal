import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { edge, ffprobe, limit, MiB, recipes, sharp, type Target } from './spec'

// Version the complete encoder + stripping policy, independently of the CLI release.
const prefix = 'd4u:v1:'
const zeros = '0'.repeat(64)
const xmpStart = '<x:xmpmeta xmlns:x="adobe:ns:meta/"><rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#">' +
  '<rdf:Description rdf:about="" xmlns:d4u="urn:d4u:media:1" d4u:spec="'
const xmpEnd = '"/></rdf:RDF></x:xmpmeta>'
export const comment = (recipe: string) => prefix + recipe + ':' + zeros
export const xmp = (recipe: string) => xmpStart + comment(recipe) + xmpEnd

function check(ok: unknown, reason: string): asserts ok {
  if (!ok) throw new Error(reason)
}

interface Box { type: string; start: number; end: number }
const name = (data: Buffer, offset: number) => data.toString('latin1', offset, offset + 4)

// Only descend through the fixed metadata path. Never search media samples for box names.
function boxes(data: Buffer, start: number, end: number, riff = false) {
  const result: Box[] = []
  while (start < end) {
    check(end - start >= 8 && result.length < 256, 'Truncated or excessive container boxes')
    const type = name(data, start + (riff ? 0 : 4))
    let size = riff ? data.readUInt32LE(start + 4) + 8 : data.readUInt32BE(start)
    let header = 8
    if (!riff && size === 1) {
      check(end - start >= 16, 'Truncated extended MP4 box')
      header = 16
      size = Number(data.readBigUInt64BE(start + 8))
    }
    // The writer always emits explicit lengths, never open-ended boxes.
    check(size >= header && size <= end - start, 'Invalid container box size')
    result.push({ type, start: start + header, end: start + size })
    start += size
    if (riff && size % 2) {
      check(data[start] === 0, 'Invalid RIFF padding')
      start++
    }
  }
  check(start === end, 'Trailing container data')
  return result
}

function one(list: Box[], type: string) {
  const matches = list.filter(box => box.type === type)
  check(matches.length === 1, 'Expected a single ' + type + ' box')
  return matches[0]
}

function webpField(b: Buffer) {
  check(name(b, 0) === 'RIFF' && name(b, 8) === 'WEBP' && b.readUInt32LE(4) === b.length - 8, 'Invalid RIFF/WebP length')
  const chunks = boxes(b, 12, b.length, true)
  const header = one(chunks, 'VP8X')
  check(header === chunks[0] && header.end - header.start === 10 && [4, 20].includes(b[header.start]),
    'Expected static WebP with only d4u XMP metadata')
  const frame = one(chunks, 'VP8 ')
  // VP8X declares the canvas separately from the lossy VP8 key frame.
  check(b.readUIntLE(header.start + 1, 3) === 0 && frame.end - frame.start >= 10 &&
    b.readUIntBE(frame.start + 3, 3) === 0x9d012a &&
    b.readUIntLE(header.start + 4, 3) + 1 === (b.readUInt16LE(frame.start + 6) & 0x3fff) &&
    b.readUIntLE(header.start + 7, 3) + 1 === (b.readUInt16LE(frame.start + 8) & 0x3fff),
  'Invalid WebP frame dimensions')
  const field = one(chunks, 'XMP ')
  check(['VP8X,VP8 ,XMP ', 'VP8X,ALPH,VP8 ,XMP '].includes(chunks.map(c => c.type).join(',')),
    'Unexpected WebP chunks or metadata')
  return field
}

function mp4Field(b: Buffer) {
  const top = boxes(b, 0, b.length)
  const ftyp = one(top, 'ftyp')
  const moov = one(top, 'moov')
  const mdat = one(top, 'mdat')
  check(ftyp === top[0] && ftyp.start === 8 && ftyp.end >= 16 &&
    /^(isom|iso2|mp4[12]|avc1|M4V )$/.test(name(b, 8)), 'Unsupported MP4 major brand')
  check(moov.start < mdat.start && mdat.end > mdat.start &&
    top.every(c => ['ftyp','moov','mdat','free'].includes(c.type)), 'Expected non-fragmented faststart MP4 (moov before mdat)')
  const children = (box: Box, skip = 0) => boxes(b, box.start + skip, box.end)
  const movie = children(moov)
  check(movie.every(c => ['mvhd','trak','udta'].includes(c.type)), 'Unexpected movie metadata or fragments')
  for (const track of movie.filter(c => c.type === 'trak')) {
    check(children(track).every(c => ['tkhd','edts','mdia'].includes(c.type)), 'Unexpected MP4 track metadata')
  }
  const user = children(one(movie, 'udta'))
  const meta = children(one(user, 'meta'), 4)
  const tags = children(one(meta, 'ilst'))
  check(user.length === 1 && meta.length === 2 && one(meta, 'hdlr') &&
    tags.every(c => ['©too','©cmt'].includes(c.type)) && tags.length <= 2, 'Unexpected MP4 metadata')
  const value = children(one(tags, '©cmt'))
  const field = one(value, 'data')
  check(value.length === 1 && field.end - field.start > 8 && b.readUInt32BE(field.start) === 1 &&
    b.readUInt32BE(field.start + 4) === 0, 'Invalid MP4 comment')
  return { ...field, start: field.start + 8 }
}

function readMarker(data: Buffer, video: boolean) {
  const { start, end } = video ? mp4Field(data) : webpField(data)
  check(end - start <= 512, 'Excessive d4u metadata')
  const raw = data.toString('latin1', start, end)
  const value = video ? raw : raw.slice(xmpStart.length, -xmpEnd.length)
  check(video || raw === xmpStart + value + xmpEnd, 'Invalid d4u XMP')
  const recipe = value.slice(prefix.length, -65)
  const stored = value.slice(-64)
  const sourceEdge = recipes.get(recipe)
  check(sourceEdge && recipe.startsWith(video ? 'mp4-' : 'webp-') && /^[a-f0-9]{64}$/.test(stored) &&
    value === prefix + recipe + ':' + stored, 'Unknown d4u marker version or recipe')
  const offset = end - (video ? 0 : xmpEnd.length) - 64
  const hash = createHash('sha256').update(data.subarray(0, offset)).update(zeros)
    .update(data.subarray(offset + 64)).digest('hex')
  return { sourceEdge, recipe, stored, hash, offset, raw }
}

// Only the fixed-width digest field is excluded. This detects edits, not a forged author.
export function seal(data: Buffer, recipe: string) {
  const video = recipe.startsWith('mp4-')
  const field = readMarker(data, video)
  check(field.recipe === recipe && field.stored === zeros, 'Expected unfilled d4u digest')
  data.write(field.hash, field.offset, 64, 'ascii')
  const result = readMarker(data, video)
  check(result.stored === result.hash, 'Cannot verify written d4u digest')
}

export class ProbeError extends Error {}
export const needProbe = 'ffprobe required to verify MP4. Install ffprobe or set D4U_FFPROBE_PATH.'

function videoDimensions(data: Buffer, marker: string) {
  const result = spawnSync(ffprobe(), ['-v','error','-protocol_whitelist','pipe','-f','mov',
    '-show_format','-show_streams','-show_chapters','-of','json','pipe:0'],
    { input: data, windowsHide: true, timeout: 15000, maxBuffer: MiB })
  // Faststart lets ffprobe exit after reading the headers, before stdin drains.
  const closedEarly = (result.error as NodeJS.ErrnoException | undefined)?.code === 'EPIPE'
  if ((result.error && !closedEarly) || result.status !== 0 || result.stderr.length)
    throw new ProbeError('ffprobe could not inspect MP4. ' + needProbe)
  let response
  try { response = JSON.parse(result.stdout.toString()) }
  catch { throw new ProbeError('Invalid ffprobe response. ' + needProbe) }
  if (!response?.format || !Array.isArray(response.streams))
    throw new ProbeError('Incomplete ffprobe response. ' + needProbe)
  const { streams, format, chapters } = response
  const tags = format?.tags
  check(!chapters?.length && tags?.comment === marker && tags.major_brand === name(data, 8) &&
    Object.keys(tags).every(k => ['comment','major_brand','minor_version','compatible_brands','encoder'].includes(k)) &&
    (!tags.encoder || /^Lavf[\d.]+$/.test(tags.encoder)), 'Unexpected MP4 tags or chapters')
  check(Array.isArray(streams) && streams.length >= 1 && streams.length <= 2, 'Unexpected MP4 stream count')
  const [v, a] = streams
  check(v.codec_type === 'video' && v.codec_name === 'h264' && v.pix_fmt === 'yuv420p' &&
    (!a || (a.codec_type === 'audio' && a.codec_name === 'aac')), 'Expected H.264 yuv420p with optional AAC')
  for (const stream of streams) {
    const t = stream.tags ?? {}
    check(!stream.disposition?.attached_pic && !stream.side_data_list?.length &&
      Object.keys(t).every(k => ['handler_name','language','encoder','vendor_id'].includes(k)) &&
      (!t.handler_name || t.handler_name === (stream === v ? 'VideoHandler' : 'SoundHandler')) &&
      (!t.language || t.language === 'und') && (!t.vendor_id || t.vendor_id === '[0][0][0][0]') &&
      (!t.encoder || /^Lavc[\d.]+ (libx264|aac)$/.test(t.encoder)), 'Unexpected stream metadata, rotation or attached picture')
  }
  check([v.width,v.height].every(n => Number.isSafeInteger(n) && n > 0 && n % 2 === 0), 'Invalid video dimensions')
  return Math.min(v.width, v.height)
}

export async function verify(data: Buffer, target: Target) {
  const video = !!target.slot
  const field = readMarker(data, video)
  check(field.stored === field.hash, 'd4u digest mismatch (file was edited)')
  check(data.length <= limit(target), 'Exceeds target ' + limit(target) / MiB + ' MiB')
  let actual
  if (video) actual = videoDimensions(data, field.raw)
  else {
    const info = await sharp()(data).metadata()
    check(info.format === 'webp' && !info.exif && !info.icc && !info.iptc && !info.orientation &&
      (info.pages ?? 1) === 1 && info.xmpAsString === field.raw && info.width > 0 && info.height > 0, 'Invalid WebP metadata')
    actual = Math.max(info.width, info.height)
  }
  check(actual <= field.sourceEdge, 'Dimensions exceed marked recipe')
  check(actual <= edge(target), 'Exceeds target ' + edge(target) + 'px (' + actual + 'px)')
  return field.sourceEdge < edge(target) ? 'Verified lower-spec ' + field.recipe + ', reusing without upscaling' :
    'Verified d4u ' + field.recipe
}
