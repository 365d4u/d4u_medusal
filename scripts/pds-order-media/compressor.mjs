import { execFile } from 'node:child_process'
import { mkdir, mkdtemp, rename, rm, stat } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { promisify } from 'node:util'
import { classify, mediaType, orderNumber, safeName, stages } from './classifier.mjs'
import { atomic, digest, matches } from './state.mjs'

// Only these controlled messages may enter the failure log.
export class FileFailure extends Error {
  constructor(code) {
    super(code.replaceAll('_', ' '))
    this.code = code
  }
}

const run = async (tool, args) => promisify(execFile)('/opt/homebrew/bin/' + tool, args, {
  env: { PATH: process.env.PATH }, timeout: 3600000,
}).catch(() => { throw new FileFailure(tool + '_failed') })
const ffmpeg = args => run('ffmpeg', ['-nostdin', '-v', 'error', '-protocol_whitelist', 'file,pipe', ...args])

async function dimensions(path) {
  const { stdout } = await run('ffprobe', ['-v', 'error', '-protocol_whitelist', 'file,pipe',
    '-select_streams', 'v:0', '-show_entries', 'stream=width,height', '-of', 'json', path])
  let stream
  try { stream = JSON.parse(stdout).streams?.[0] }
  catch { throw new FileFailure('ffprobe_failed') }
  const { width, height } = stream ?? {}
  if (!width || !height) throw new FileFailure('corrupt_media')
  return { width, height }
}

export function paths(stage, hash, ext) {
  const suffix = stage + '/' + hash.slice(0, 2) + '/' + hash + '.' + ext
  return { local: 'processed/' + suffix, r2_key: 'c365/order-media/' + suffix }
}

export async function compress(root, source, stage, type) {
  const dir = await mkdtemp(join(root, 'processed/.encode-'))
  const ext = type === 'image' ? 'webp' : 'mp4'
  const tmp = join(dir, ext + '.tmp')
  try {
    if (type === 'image') {
      const encode = async input => {
        const { width, height } = await dimensions(input)
        const resize = Math.max(width, height) > 2400
          ? ['-resize', ...(width > height ? ['2400', '0'] : ['0', '2400'])] : []
        await run('cwebp', ['-quiet', '-q', '85', '-m', '4', ...resize, input, '-o', tmp])
      }
      const viaPng = async () => {
        const frame = join(dir, 'frame.png')
        await ffmpeg(['-i', source, '-frames:v', '1', frame])
        await encode(frame)
      }
      if (/\.(png|jpe?g|webp)$/i.test(source)) {
        try {
          await encode(source)
        } catch (error) {
          if (!(error instanceof FileFailure)) throw error
          // Normalize unusual headers or color spaces once. Preserve the initial diagnosis.
          try { await viaPng() } catch (fallback) {
            if (fallback.code === 'ffmpeg_failed') throw error
            throw fallback
          }
        }
      } else await viaPng()
    } else {
      await ffmpeg(['-i', source, '-map', '0:v:0', '-map', '0:a:0?', '-c:v', 'libx264',
        '-pix_fmt', 'yuv420p', '-movflags', '+faststart', '-crf', '24', '-vf',
        "scale='min(1080,iw)':'min(1920,ih)':force_original_aspect_ratio=decrease:force_divisible_by=2",
        '-c:a', 'aac', '-b:a', '128k', '-f', 'mp4', tmp])
    }
    const r2_sha256 = await digest(tmp)
    const { local, r2_key } = paths(stage, r2_sha256, ext)
    const metadata = { r2_sha256, r2_key, size_processed: (await stat(tmp)).size, ...await dimensions(tmp) }
    await mkdir(dirname(join(root, local)), { recursive: true })
    await rename(tmp, join(root, local))
    return metadata
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
}

export async function processFile(root, item, state, client, clean = false) {
  const { order_no, stage, file_id, revision_id, pds_sha1, original_name } = item
  const type = mediaType(original_name)
  if (item.decision !== 'include' || !type || !stages.includes(stage) ||
    classify(order_no, original_name).decision === 'blocked' ||
    (pds_sha1 != null && !/^[a-f0-9]{40}$/i.test(pds_sha1)) ||
    (revision_id != null && !/^[\w-]+$/.test(revision_id)) ||
    !order_no || orderNumber(order_no) !== order_no || !/^[\w-]+$/.test(file_id) ||
    !(pds_sha1 || revision_id) || safeName(original_name) !== original_name) throw new Error('Invalid manifest item')
  const drive = item.drive_id || '1070'
  const raw = join(root, 'raw', drive === '1070' ? '' : drive, order_no, file_id + '_' + original_name)
  const previous = state.get(item)
  if (previous && /^[a-f0-9]{64}$/.test(previous.r2_sha256)) {
    const { local } = paths(stage, previous.r2_sha256, type === 'image' ? 'webp' : 'mp4')
    if (await matches(join(root, local), previous.r2_sha256)) {
      if (clean) await rm(raw, { force: true })
      return 'skipped'
    }
  }
  if (!await matches(raw, pds_sha1, 'sha1')) {
    await atomic(raw, async tmp => {
      try {
        await client.downloadToFile(file_id, tmp, drive)
      } catch {
        throw new FileFailure('download_failed')
      }
      if (!(await stat(tmp)).size) throw new FileFailure('zero_bytes')
      if (pds_sha1 && !await matches(tmp, pds_sha1, 'sha1')) throw new FileFailure('sha1_mismatch')
      if (item.size_raw != null && item.size_raw !== (await stat(tmp)).size) throw new FileFailure('size_mismatch')
    })
  }
  const size_raw = (await stat(raw)).size
  if (!size_raw) throw new FileFailure('zero_bytes')
  const output = await compress(root, raw, stage, type)
  await state.commit({ drive_id: drive, file_id, revision_id, pds_sha1, order_no, stage, original_name,
    size_raw, ...output, updated_at: new Date().toISOString() })
  if (clean) await rm(raw, { force: true })
  return 'processed'
}
