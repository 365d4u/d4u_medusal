import {
  existsSync, linkSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, renameSync, rmSync, statSync, writeFileSync,
} from 'node:fs'
import { basename, dirname, extname, join, relative, sep } from 'node:path'
import { validateCatalogCliProductManifest, type CliDomain } from '../../../contracts/src/catalog-cli'
import { isContentVideo, validateDailyManifest, validateReviewManifest } from '../../../contracts/src/content-cli'
import { output, readJson } from '../runtime'
import { filename, streamHash, type Prepared } from '../media/encode'
import { catalogRefs, checkedPath, contentRefs, inputPath, inside, safePath } from '../media/inspect'
import { checkPrepared, preflight, prepare, sidecar, sources, type Group, type Job } from '../media/plan'
import { MediaRun } from '../media/report'
import { digest, mediaTools } from '../media/spec'
import { replaceProductMedia } from './media'

interface Options {
  manifest?: string; profile?: string; slot?: string; out?: string
  recursive?: boolean; force?: boolean; 'dry-run'?: boolean
}

function fromManifest(path: string) {
  const name = basename(path)
  const raw = readJson(path)
  const dir = dirname(path)
  if (name === 'product.json') {
    const input = validateCatalogCliProductManifest(raw)
    return { dir, name, domain: 'catalog' as const, refs: catalogRefs(input),
      rewrite: (replace: (name: string) => string) => validateCatalogCliProductManifest(replaceProductMedia(input, replace)) }
  }
  if (name !== 'daily.json' && name !== 'review.json') throw new Error('Expected product.json, review.json or daily.json')
  const domain = name === 'daily.json' ? 'daily' : 'reviews'
  const validate = domain === 'daily' ? validateDailyManifest : validateReviewManifest
  const input = validate(raw)
  return { dir, name, domain, refs: contentRefs(domain, input.media),
    rewrite: (replace: (name: string) => string) => validate({ ...raw, ...(input.media && { media: input.media.map(replace) }) }) }
}

function looseFiles(inputs: string[], domain: CliDomain, out: string, { slot, recursive }: Options) {
  if (slot !== undefined && (domain !== 'catalog' || !['cover','detail'].includes(slot)))
    throw new Error('Use --slot cover|detail for catalog videos only')
  const refs: Group['refs'] = []
  const seen = new Set<string>()
  function add(path: string, root: string, explicit: boolean) {
    if (seen.has(path)) return
    seen.add(path)
    const video = isContentVideo(path)
    if (!video && !/\.(jpe?g|png|webp|gif)$/i.test(path)) {
      if (explicit) throw new Error('Unsupported media: ' + basename(path))
      return
    }
    if (video && domain === 'catalog' && !slot) throw new Error('Catalog videos require --slot cover|detail: ' + basename(path))
    refs.push({ root, name: relative(root, path), slot: !video ? undefined : domain === 'catalog' ?
      (slot === 'cover' ? 'cover' : 'detail') : domain })
  }
  function walk(path: string, root: string) {
    for (const item of readdirSync(path, { withFileTypes: true }).sort((a,b) => a.name.localeCompare(b.name, 'en'))) {
      const file = join(path, item.name)
      if (item.isSymbolicLink()) throw new Error('Symbolic link not allowed: ' + file)
      if (file === out || item.name.startsWith('.d4u-')) continue
      if (item.isDirectory() && recursive) walk(file, root)
      if (item.isFile()) add(file, root, false)
    }
  }
  for (const input of inputs) {
    const path = inputPath(input)
    if (statSync(path).isDirectory()) {
      if (inside(out, path)) throw new Error('Output cannot contain the input directory')
      walk(path, path)
    } else add(path, dirname(path), true)
  }
  if (!refs.length) throw new Error('No supported media inputs')
  return refs
}

const canonical = (path: string) => path.normalize('NFC').toLowerCase()

// Resolve every collision before encoding. No source may be a destination, even with --force.
function destinations(jobs: Job[], manifest: boolean) {
  const names = jobs.map(({ file }) => join(manifest ? 'media' : '', dirname(file.name), filename(file)))
  const counts = new Map<string, number>()
  for (const name of names) counts.set(canonical(name), (counts.get(canonical(name)) ?? 0) + 1)
  const used = new Set<string>()
  return jobs.map(({ file, row }, index) => {
    let name = names[index]
    const ext = extname(name)
    if (counts.get(canonical(name))! > 1) name = join(dirname(name), basename(file.name) + ext)
    const stem = name.slice(0, -ext.length)
    for (let i = 0; used.has(canonical(name)); i++) {
      const suffix = i ? digest(file.hash + ':' + i) : file.hash
      name = stem + '-' + suffix.slice(0, 10) + ext
    }
    used.add(canonical(name))
    if (name.split(sep).some(part => !part || part.startsWith('.') || /[. ]$|[<>:"|?*\\\x00-\x1f]/.test(part) ||
      /^(con|prn|aux|nul|com\d|lpt\d)(\.|$)/i.test(part) || Buffer.byteLength(part) > 255))
      throw new Error('Unsafe output name: ' + name)
    row.output = name.split(sep).join('/')
    return name
  })
}

function checkDestinations(out: string, names: string[], inputs: string[], force: boolean) {
  const protectedNames = new Set(inputs.map(canonical))
  const ids = new Set(inputs.map(path => {
    const stat = statSync(path)
    return stat.dev + ':' + stat.ino
  }))
  const outputs = new Set(names.map(canonical))
  for (const name of names) {
    const path = safePath(out, name)
    const info = lstatSync(path, { throwIfNoEntry: false })
    if (protectedNames.has(canonical(path)) || (info && ids.has(info.dev + ':' + info.ino)))
      throw new Error('Cannot overwrite source: ' + name)
    if (info && (!info.isFile() || (!force && name !== sidecar)))
      throw new Error('Output already exists: ' + name + '. Choose another --out or use --force.')
    for (let parent = dirname(path); inside(out, parent); parent = dirname(parent)) {
      if (outputs.has(canonical(relative(out, parent))) || (existsSync(parent) && !statSync(parent).isDirectory()))
        throw new Error('Output directory conflict: ' + parent)
      if (parent === out) break
    }
  }
}

const json = (data: unknown) => JSON.stringify(data, null, 2) + '\n'

export async function compress(inputs: string[], options: Options) {
  if (options.manifest !== undefined && (inputs.length || options.slot !== undefined || options.recursive))
    throw new Error('--manifest cannot be combined with inputs, --slot or --recursive')
  const path = options.manifest === undefined ? undefined : inputPath(options.manifest)
  const manifest = path ? fromManifest(path) : undefined
  const domain = options.profile ?? manifest?.domain
  if (domain !== 'catalog' && domain !== 'reviews' && domain !== 'daily') throw new Error('Specify --profile catalog|reviews|daily')
  if (manifest && domain !== manifest.domain) throw new Error('Profile does not match manifest')
  const out = checkedPath(options.out ?? join('d4u-ready', domain))
  const refs = manifest?.refs ?? looseFiles(inputs, domain, out, options)
  const tools = mediaTools()
  const run = new MediaRun()
  const group = { dir: manifest?.dir ?? process.cwd(), target: manifest?.name ?? domain, refs }
  const [{ jobs }] = await preflight(domain, [group], tools, {}, run, { offline: true, loose: !manifest })
  const names = destinations(jobs, !!manifest)
  const mapping = new Map(jobs.map(({ file, row }) => [file.name, row.output!]))
  const rewritten = manifest?.rewrite(name => mapping.get(name) ?? name)
  const originals = jobs.map(job => job.file.path)
  if (path) originals.push(path)
  const saveStreams = domain === 'catalog' && jobs.some(j => j.file.slot)
  const planned = [...names, ...(saveStreams ? [sidecar] : []), ...(manifest ? [manifest.name] : [])]
  const check = () => checkDestinations(out, planned, originals, !!options.force)
  check()
  const hashes = saveStreams ? sources(out) : {}
  if (!options['dry-run']) {
    mkdirSync(out, { recursive: true, mode: 0o700 })
    const stage = mkdtempSync(join(out, '.d4u-stage-'))
    const staged: string[] = []
    function write(name: string, data: string | Buffer) {
      const dest = join(stage, name)
      mkdirSync(dirname(dest), { recursive: true, mode: 0o700 })
      writeFileSync(dest, data, { flag: 'wx', mode: 0o600 })
      staged.push(name)
      return dest
    }
    try {
      const pair: Omit<Prepared,'data'>[] = []
      for (const [index, job] of jobs.entries()) {
        const { data, ...info } = await prepare(job, run)
        const dest = write(names[index], data)
        if (saveStreams && job.file.slot) {
          const current = info.outputStream ?? (tools.ffmpeg ? await streamHash(dest) : undefined)
          if (current) {
            info.outputStream = current
            hashes[digest(data)] = { source: info.streamHash ?? current, output: current }
          }
          pair.push(info)
        }
      }
      if (manifest) checkPrepared(pair)
      if (Object.keys(hashes).length) write(sidecar, json(hashes))
      if (manifest) write(manifest.name, json(rewritten))
      checkedPath(out)
      check()
      for (const name of staged) {
        const dest = safePath(out, name)
        mkdirSync(dirname(dest), { recursive: true, mode: 0o700 })
        if (options.force || name === sidecar) renameSync(join(stage, name), dest)
        else linkSync(join(stage, name), dest)
      }
    } finally {
      rmSync(stage, { recursive: true, force: true })
    }
  }
  output({ profile: domain, out, manifest: manifest?.name, dry_run: !!options['dry-run'], media_tools: tools, ...run.result() }, () => {
    console.log((options['dry-run'] ? 'Preview: ' : 'Output: ') + out)
    console.table(run.media.map(({ name, output, decision, reason, before_bytes, after_bytes }) =>
      ({ name, output, decision, reason, before_bytes, after_bytes })))
    run.print()
  })
}
