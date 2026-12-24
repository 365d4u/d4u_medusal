import { createHash } from 'node:crypto'
import { closeSync, lstatSync, openSync, readFileSync, readSync, realpathSync, statSync } from 'node:fs'
import { extname, isAbsolute, join, parse, relative, resolve, sep } from 'node:path'
import { type CatalogCliProductManifest, type CliDomain } from '../../../contracts/src/catalog-cli'
import { IMAGE_MAX_BYTES } from '../../../contracts/src/media-upload'
import { storefrontHttpsUrl } from '../../../contracts/src/storefront'
import { contentMediaUrl, isContentVideo, type ContentDomain } from '../../../contracts/src/content-cli'
import { digest, MiB, type Slot, type Target } from './spec'

export interface Reference { name: string; slot?: Slot; remote?: boolean }
export interface Asset extends Target {
  name: string; path: string; kind: 'image' | 'video'; type: string; size: number; hash: string; marked: boolean
}

export function catalogRefs(input: CatalogCliProductManifest) {
  const refs: Reference[] = []
  const add = (name?: string | null, slot?: Slot) => {
    if (name) refs.push({ name, slot, remote: !!storefrontHttpsUrl(name) })
  }
  for (const image of new Set([...(input.images ?? []), ...(input.gallery_images ?? []).map(i=>i.url), input.thumbnail])) add(image)
  add(input.catalog_cover_video, 'cover')
  add(input.video, 'detail')
  return refs
}
export const contentRefs = (domain: ContentDomain, media: string[] = []): Reference[] =>
  [...new Set(media)].map(name => ({ name, slot: isContentVideo(name) ? domain : undefined, remote: contentMediaUrl(name) }))

export function inside(root: string, file: string) {
  const rel = relative(root, file)
  return !isAbsolute(rel) && rel.split(sep)[0] !== '..'
}

// Resolve OS aliases (e.g. /tmp on macOS) once at the root. Below it no link may be followed.
export function safePath(root: string, name: string) {
  if (isAbsolute(name) || /^[a-z]:/i.test(name) || name.split(/[/\\]/).includes('..'))
    throw new Error('File outside manifest directory: ' + name)
  let path = root
  for (const part of name.split(sep)) {
    path = join(path, part)
    if (lstatSync(path, { throwIfNoEntry: false })?.isSymbolicLink()) throw new Error('Symbolic link not allowed: ' + name)
  }
  if (!inside(root, path)) throw new Error('Path escapes directory: ' + name)
  return path
}

export function checkedPath(arg: string) {
  if (!arg.trim()) throw new Error('Expected a nonempty path')
  const path = resolve(arg)
  const root = parse(path).root
  let current = root
  for (const part of path.slice(root.length).split(sep)) {
    current = join(current, part)
    if (process.platform === 'darwin' && ['/tmp','/var','/etc'].includes(current)) {
      current = realpathSync(current)
    } else if (lstatSync(current, { throwIfNoEntry: false })?.isSymbolicLink()) {
      throw new Error('Symbolic link not allowed: ' + arg)
    }
  }
  return current
}

export const inputPath = (arg: string) => realpathSync(checkedPath(arg))

function format(bytes: Buffer) {
  if (bytes.subarray(0, 3).equals(Buffer.from([255,216,255]))) return 'image/jpeg'
  if (bytes.subarray(0, 8).equals(Buffer.from([137,80,78,71,13,10,26,10]))) return 'image/png'
  if (/^GIF8[79]a$/.test(bytes.toString('latin1', 0, 6))) return 'image/gif'
  if (bytes.toString('latin1', 0, 4) === 'RIFF' && bytes.toString('latin1', 8, 12) === 'WEBP') return 'image/webp'
  if (bytes.length >= 12 && bytes.toString('latin1', 4, 8) === 'ftyp') return 'video/mp4'
  return null
}

// Hash large camera originals with bounded memory, including during offline validation.
export function fingerprint(path: string) {
  const hash = createHash('sha256')
  const fd = openSync(path, 'r')
  try {
    const chunk = Buffer.allocUnsafe(1024 * 1024)
    let length = readSync(fd, chunk)
    const type = format(chunk.subarray(0, length))
    // A hint only. The fixed field must subsequently be found by the structural parser.
    let marked = false
    let previous = Buffer.alloc(0)
    while (length) {
      if (!marked && (type === 'video/mp4' || type === 'image/webp')) {
        const block = chunk.subarray(0, length)
        marked = block.includes('d4u:') || Buffer.concat([previous, block.subarray(0, 4)]).includes('d4u:')
        previous = Buffer.from(block.subarray(-4))
      }
      hash.update(chunk.subarray(0, length))
      length = readSync(fd, chunk)
    }
    return { hash: hash.digest('hex'), type, marked }
  } finally {
    closeSync(fd)
  }
}

export function inspect(dir: string, ref: Reference, domain: CliDomain): Asset {
  const { name, slot } = ref
  const path = safePath(dir, name)
  const stat = statSync(path)
  const ext = extname(name).toLowerCase()
  const max = slot ? 300 * MiB : ext === '.gif' ? IMAGE_MAX_BYTES : 50 * MiB
  if (!stat.isFile() || !stat.size || stat.size > max) throw new Error('Expected file up to ' + max / MiB + ' MiB: ' + name)
  const { type, hash, marked } = fingerprint(path)
  const kind = slot ? 'video' : 'image'
  if (!type || (slot ? type !== 'video/mp4' || !['.mp4', '.mov'].includes(ext)
    : type !== 'image/' + ext.slice(1).replace(/^jpg$/, 'jpeg')))
    throw new Error('Invalid ' + kind + ' format or extension: ' + name)

  return { name, path, domain, slot, kind, type: ext === '.mov' ? 'video/quicktime' : type, size: stat.size, hash, marked }
}

export function original(file: Asset) {
  const data = readFileSync(file.path)
  if (digest(data) !== file.hash) throw new Error('File changed after validation: ' + file.name)
  return data
}
