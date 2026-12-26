import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { createReadStream } from 'node:fs'
import { stat } from 'node:fs/promises'
import { createHash } from 'node:crypto'
import { join } from 'node:path'
import { limits } from './policy.mjs'
import { failure } from './download.mjs'

const execute = promisify(execFile)
const safeInput = ['-v', 'error', '-protocol_whitelist', 'file,pipe',
  '-format_whitelist', 'image2,jpeg_pipe,png_pipe,webp_pipe,bmp_pipe,tiff_pipe,gif,apng,mov,mp4,m4a,3gp,3g2,mj2,avi,matroska,webm,asf,mpegts,flv']

export async function transcode(dir, source, kind, signal) {
  const run = async (tool, args) => {
    try {
      return await execute(tool, args, { env: { PATH: process.env.PATH }, signal,
        timeout: 3600000, killSignal: 'SIGKILL' })
    } catch (err) { throw failure(err.killed ? 504 : 422) }
  }
  const ffmpeg = args => run('ffmpeg', ['-nostdin', ...safeInput, ...args])
  async function probe(input) {
    const { stdout } = await run('ffprobe', [...safeInput, '-select_streams', 'v:0',
      '-show_entries', 'stream=width,height:format=duration', '-of', 'json', input])
    const { streams, format } = JSON.parse(stdout)
    const { width, height } = streams?.[0] ?? {}
    if (!width || !height) throw failure(422)
    return { width, height, duration: Math.round(Number(format?.duration || 0) * 1000) }
  }
  const ext = kind === 'image' ? 'webp' : 'mp4'
  const output = join(dir, ext + '.tmp')
  if (kind === 'image') {
    const encode = async input => {
      const { width, height } = await probe(input)
      const resize = Math.max(width, height) > 2400
        ? ['-resize', ...(width > height ? ['2400', '0'] : ['0', '2400'])] : []
      await run('cwebp', ['-quiet', '-q', '85', '-m', '4', ...resize, input, '-o', output])
    }
    const viaPng = async () => {
      const frame = join(dir, 'frame.png')
      await ffmpeg(['-i', source, '-frames:v', '1', frame])
      await encode(frame)
    }
    if (/\.(png|jpe?g|webp)$/i.test(source)) {
      try { await encode(source) } catch (err) {
        if (signal.aborted || err.status !== 422) throw err
        await viaPng()
      }
    } else await viaPng()
  } else {
    await ffmpeg(['-i', source, '-map', '0:v:0', '-map', '0:a:0?', '-c:v', 'libx264', '-preset', 'veryfast',
      '-pix_fmt', 'yuv420p', '-movflags', '+faststart', '-crf', '24', '-vf',
      "scale='min(1080,iw)':'min(1920,ih)':force_original_aspect_ratio=decrease:force_divisible_by=2",
      '-c:a', 'aac', '-b:a', '128k', '-f', 'mp4', output])
  }
  const bytes = (await stat(output)).size
  if (bytes > limits[kind]) throw failure(413)
  const hash = createHash('sha256')
  for await (const chunk of createReadStream(output, { signal })) hash.update(chunk)
  return { ...await probe(output), output, bytes, ext, sha: hash.digest('hex') }
}
