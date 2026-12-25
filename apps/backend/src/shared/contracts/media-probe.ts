// AUTO-GENERATED from packages/*/src — DO NOT EDIT DIRECTLY
// Node-only binary reader shared by the CLI and backend. Keep out of browser entry points.
import { displayDimensions, type DisplayDimensions } from './media-upload'

type ReadRange = (offset: number, length: number) => Promise<{ bytes: Buffer; total: number }>
const maxMoov = 2 * 1024 * 1024
const maxHeader = 512 * 1024

function oriented(w: number, h: number, swap = false) {
  return swap ? displayDimensions(h, w) : displayDimensions(w, h)
}

function exifSwap(tiff: Buffer) {
  const little = tiff.toString('ascii', 0, 2) === 'II'
  const short = (p: number) => little ? tiff.readUInt16LE(p) : tiff.readUInt16BE(p)
  const long = (p: number) => little ? tiff.readUInt32LE(p) : tiff.readUInt32BE(p)
  if (short(2) !== 42) return false
  const start = long(4), count = short(start)
  for (let i = 0; i < count; i++) {
    const p = start + 2 + i * 12
    if (short(p) === 0x112 && short(p+2) === 3 && long(p+4) === 1)
      return [5,6,7,8].includes(short(p+8))
  }
  return false
}

function image(b: Buffer) {
  if (b.readUInt16BE() === 0xffd8) {
    let swap = false
    for (let p = 2; p < b.length;) {
      if (b[p++] !== 255) break
      while (b[p] === 255) p++
      const marker = b[p++]
      if (marker === 0xda || marker === 0xd9) break
      const n = b.readUInt16BE(p)
      if (n < 2 || p+n > b.length) break
      if (marker === 0xe1 && b.toString('latin1',p+2,p+8) === 'Exif\0\0')
        swap = exifSwap(b.subarray(p+8,p+n))
      if (n >= 8 && marker >= 0xc0 && marker <= 0xcf && ![0xc4,0xc8,0xcc].includes(marker))
        return oriented(b.readUInt16BE(p+5), b.readUInt16BE(p+3), swap)
      p += n
    }
  }
  if (b.toString('hex',0,8) === '89504e470d0a1a0a' && b.toString('latin1',12,16) === 'IHDR')
    return oriented(b.readUInt32BE(16),b.readUInt32BE(20))
  if (/^GIF8[79]a$/.test(b.toString('latin1',0,6))) return oriented(b.readUInt16LE(6),b.readUInt16LE(8))
  if (b.toString('latin1',0,4) === 'RIFF' && b.toString('latin1',8,12) === 'WEBP') {
    switch (b.toString('latin1',12,16)) {
      case 'VP8X': return oriented(1+b.readUIntLE(24,3),1+b.readUIntLE(27,3))
      case 'VP8L': {
        if (b[20] !== 0x2f) return null
        const packed = b.readUInt32LE(21)
        return oriented(1+(packed & 16383),1+((packed >>> 14) & 16383))
      }
      case 'VP8 ':
        if (b.readUIntBE(23,3) === 0x9d012a) return oriented(b.readUInt16LE(26)&16383,b.readUInt16LE(28)&16383)
    }
  }
  return null
}

function header(b: Buffer, at: number, remaining: number) {
  const n = b.readUInt32BE(at)
  const skip = n === 1 ? 16 : 8
  const size = n === 1 ? Number(b.readBigUInt64BE(at+8)) : n || remaining
  if (size < skip || size > remaining || at+skip > b.length) throw Error('Invalid box')
  return { size, skip, type:b.toString('latin1',at+4,at+8) }
}

function* children(b: Buffer, type: string, start = 0) {
  for (let p = start; p+8 <= b.length;) {
    const box = header(b,p,b.length-p)
    if (box.type === type) yield b.subarray(p+box.skip,p+box.size)
    p += box.size
  }
}
function child(b: Buffer | undefined, type: string, start = 0): Buffer | undefined {
  if (b) for (const item of children(b,type,start)) return item
}

// A muxer may already have applied SAR to tkhd. Use the coded sample width
// when available, so the horizontal spacing is applied exactly once.
function trackSize(moov: Buffer) {
  for (const track of children(moov,'trak')) {
    const mdia = child(track,'mdia')
    if (child(mdia,'hdlr')?.toString('latin1',8,12) !== 'vide') continue
    const tk = child(track,'tkhd')
    if (!tk || tk[0] > 1) continue
    const matrix = tk[0] === 1 ? 52 : 40
    const rotated = !tk.readInt32BE(matrix) && !tk.readInt32BE(matrix+16) &&
      !!tk.readInt32BE(matrix+4) && !!tk.readInt32BE(matrix+12)
    let width = tk.readUInt32BE(matrix+36) / 65536
    const height = tk.readUInt32BE(matrix+40) / 65536
    const stsd = child(child(child(mdia,'minf'),'stbl'),'stsd')
    if (stsd && stsd.length >= 94) {
      const entry = header(stsd,8,stsd.length-8)
      const sample = stsd.subarray(8+entry.skip,8+entry.size)
      const pasp = child(sample,'pasp',78)
      if (pasp) {
        const coded = sample.readUInt16BE(24) || width
        width = coded * pasp.readUInt32BE(0) / pasp.readUInt32BE(4)
      }
    }
    const size = oriented(Math.round(width),Math.round(height),rotated)
    if (size) return size
  }
  return null
}

// Jump over mdat by its declared size. Never search arbitrary payload bytes for "moov".
export async function probeDisplaySize(read: ReadRange): Promise<DisplayDimensions | null> {
  try {
    const { bytes, total } = await read(0,65536)
    if (!Number.isSafeInteger(total) || total < 8 || total > 512*1024*1024 || bytes.length !== Math.min(65536,total)) return null
    async function slice(offset: number, length: number) {
      if (offset+length <= bytes.length) return bytes.subarray(offset,offset+length)
      const next = await read(offset,length)
      if (next.total !== total || next.bytes.length !== length) throw Error('Short range')
      return next.bytes
    }
    if (!['ftyp','wide','free','moov','mdat','skip'].includes(bytes.toString('latin1',4,8))) {
      const result = image(bytes)
      if (result || bytes.readUInt16BE() !== 0xffd8 || bytes.length === total) return result
      return image(await slice(0,Math.min(total,maxHeader)))
    }
    for (let p = 0, i = 0; i < 32 && p+8 <= total; i++) {
      const box = header(await slice(p,Math.min(16,total-p)),0,total-p)
      if (box.type === 'moov') {
        if (box.size > maxMoov) return null
        return trackSize(await slice(p+box.skip,box.size-box.skip))
      }
      p += box.size
    }
  } catch { /* Unsupported, truncated, inaccessible or over budget. */ }
  return null
}
