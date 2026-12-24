import { probeDisplaySize } from '../../../contracts/src/media-probe'
import type { UploadDimensions } from '../../../contracts/src/media-upload'
import { execFile } from 'node:child_process'
import { copyFileSync, mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, extname, join } from 'node:path'
import { promisify } from 'node:util'
import { fingerprint, original, type Asset } from './inspect'
import { comment, seal, verify, xmp } from './marker'
import type { MediaRun } from './report'
import { digest, edge, ffmpeg, imageRecipe, limit, MiB, profiles, quality, retry, sharp, videoRecipe } from './spec'

export function outputDimensions(data: Buffer) {
  return probeDisplaySize(async (offset,length)=>({bytes:data.subarray(offset,offset+length),total:data.length}))
}

export interface Prepared extends UploadDimensions {
  data: Buffer; type: string; filename: string; action: string
  videoHash?: string; streamHash?: string; transcodedHash?: string; outputStream?: string
}
const exec = promisify(execFile)
const hashArgs = ['-map','0:V:0','-c','copy','-f','hash','-hash','sha256','pipe:1']
const inputArgs = ['-nostdin','-y','-v','error','-protocol_whitelist','file','-i']
function parseHash(stdout: string) {
  const hash = /^SHA256=([a-f0-9]{64})/im.exec(stdout)?.[1]
  if (!hash) throw new Error('Missing video stream hash')
  return hash
}

export async function streamHash(path: string) {
  const { stdout } = await exec(ffmpeg, [...inputArgs, path, ...hashArgs], { windowsHide: true, timeout: 60000 })
  return parseHash(stdout)
}

export function passthrough(file: Asset, action: string): Prepared {
  return { data: original(file), type: file.type, filename: basename(file.name), action,
    ...(file.slot && { videoHash: file.hash }) }
}

export function filename(file: Asset) {
  return file.type === 'image/gif' ? basename(file.name) :
    basename(file.name, extname(file.name)) + (file.slot ? '.mp4' : '.webp')
}

async function image(file: Asset, keep: boolean, run: MediaRun): Promise<Prepared> {
  const input = passthrough(file, 'kept original')
  const size = edge(file)
  const recipe = imageRecipe(size)
  const source = sharp()(input.data)
  const { width, height } = await source.metadata()
  run.imageEncodes++
  const data = await source.rotate().resize({ width: size, height: size, fit: 'inside', withoutEnlargement: true })
    .withXmp(xmp(recipe)).webp({ quality }).toBuffer()
  if (keep && Math.max(width, height) <= size && input.data.length <= limit(file) && input.data.length <= data.length)
    return input
  seal(data, recipe)
  await verify(data, file)
  return { data, type: 'image/webp', filename: filename(file), action: 'compressed' }
}

async function video(file: Asset, keep: boolean, run: MediaRun): Promise<Prepared> {
  const profile = profiles[file.slot!]
  const temp = mkdtempSync(join(tmpdir(), 'd4u-video-'))
  try {
    const source = join(temp, 'input' + extname(file.name))
    const output = join(temp, 'output.mp4')
    copyFileSync(file.path, source)
    if (fingerprint(source).hash !== file.hash) throw new Error('File changed after validation: ' + file.name)
    async function encode(spec: typeof retry) {
      const even = (side: string) => 'trunc(min(' + spec.edge + ',' + side + ')/2)*2'
      const scale = "scale='if(lte(iw,ih)," + even('iw') + ",-2)':'if(lte(iw,ih),-2," + even('ih') + ")'"
      run.videoEncodes++
      const { stdout } = await exec(ffmpeg, [
        ...inputArgs, source, ...hashArgs,
        '-map', '0:V:0', '-map', '0:a:0?', '-vf', scale, '-c:v', 'libx264', '-pix_fmt', 'yuv420p',
        '-crf', String(spec.crf), '-preset', 'medium', '-movflags', '+faststart', '-c:a', 'aac', '-b:a', spec.audio,
        '-map_metadata', '-1', '-map_metadata:s', '-1', '-map_chapters', '-1',
        '-metadata', 'comment=' + comment(videoRecipe(spec)), output,
      ], { windowsHide: true })
      return { size: statSync(output).size, stdout, spec }
    }
    let result = await encode(profile)
    if (file.slot === 'reviews' && result.size > profile.max) {
      result = await encode(retry)
      if (result.size > profile.max) throw new Error('Review video still exceeds 10 MiB at 540p. Trim the clip and retry.')
    }
    if (result.size > profile.max) throw new Error('Transcoded video exceeds ' + profile.max / MiB + ' MiB')
    const data = readFileSync(output)
    seal(data, videoRecipe(result.spec))
    await verify(data, file)
    const streamHash = parseHash(result.stdout)
    const videoHash = digest(data)
    if (keep && file.type === 'video/mp4' && file.size <= profile.pass && result.size > file.size)
      return { ...passthrough(file, 'kept smaller MP4'), streamHash, transcodedHash: videoHash }
    return { data, type: 'video/mp4', filename: filename(file), action: 'transcoded ' + result.spec.edge + 'p',
      videoHash, streamHash }
  } finally {
    rmSync(temp, { recursive: true, force: true })
  }
}

export async function encode(file: Asset, keep: boolean, run: MediaRun) {
  try {
    return await (file.slot ? video(file, keep, run) : image(file, keep, run))
  } catch (error) {
    throw new Error((file.slot ? 'ffmpeg' : 'sharp') + ' failed for ' + file.name + ': ' + (error as Error).message)
  }
}
