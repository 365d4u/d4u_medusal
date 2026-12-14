import { translateAdmin } from './admin-i18n'

type CoreFileName = 'ffmpeg-core.js' | 'ffmpeg-core.wasm'

const CORE_FILES: Record<CoreFileName, string> = {
  'ffmpeg-core.js': 'sha384-9KlAmgHu5wDqdgQvFhQGZOtKdCwGcMppDhM/kBkUpZ5LS7KGuAHbE+NgtJQEf84i',
  'ffmpeg-core.wasm': 'sha384-U1VDhkPYrM3wTCT4/vjSpSsKqG/UjljYrYCI4hBSJ02svbCkxuCi6U6u/peg5vpW',
}

const CORE_SOURCES = [
  'https://cdn.jsdelivr.net/npm/@ffmpeg/core@0.12.10/dist/esm/',
  'https://unpkg.com/@ffmpeg/core@0.12.10/dist/esm/',
]

const HEVC_TAGS = new Set(['hvc1', 'hev1', 'dvh1', 'dvhe'])
const OTHER_VIDEO_TAGS = new Set(['avc1', 'avc2', 'avc3', 'avc4', 'av01', 'vp08', 'vp09', 'mp4v'])

interface Mp4Box {
  type: string
  start: number
  end: number
}

interface ProbeStream {
  codec_type?: string
  codec_name?: string
  duration?: string | number
}

interface ProbeResult {
  streams?: ProbeStream[]
  format?: { duration?: string | number }
}

function fourCC(view: DataView, offset: number): string {
  return String.fromCharCode(...new Uint8Array(view.buffer, view.byteOffset + offset, 4))
}

function readBox(view: DataView, offset: number, limit: number): Mp4Box | null {
  if (offset + 8 > Math.min(limit, view.byteLength)) return null
  let header = 8
  let size = view.getUint32(offset)
  if (size === 1) {
    header = 16
    if (offset + header > Math.min(limit, view.byteLength)) return null
    size = Number(view.getBigUint64(offset + 8))
  } else if (size === 0) {
    size = limit - offset
  }
  if (!Number.isSafeInteger(size) || size < header || size > limit - offset) return null
  return { type: fourCC(view, offset + 4), start: offset + header, end: offset + size }
}

function* childBoxes(view: DataView, start: number, end: number): Generator<Mp4Box> {
  for (let offset = start; offset < end;) {
    const box = readBox(view, offset, end)
    if (!box) return
    yield box
    offset = box.end
  }
}

function childBox(view: DataView, parent: Mp4Box | null, type: string): Mp4Box | null {
  if (!parent) return null
  for (const box of childBoxes(view, parent.start, parent.end)) {
    if (box.type === type) return box
  }
  return null
}

async function mp4Codecs(file: File, signal: AbortSignal): Promise<string[]> {
  // An MP4/MOV can store moov after the video data. Skip large boxes by size.
  if (!/\.(mp4|m4v|mov|3gp)$/i.test(file.name) && !/^video\/(mp4|quicktime)$/.test(file.type)) return []
  let offset = 0
  for (let i = 0; i < 256 && offset + 8 <= file.size; i++) {
    signal.throwIfAborted()
    const header = new DataView(await file.slice(offset, offset + 16).arrayBuffer())
    const box = readBox(header, 0, file.size - offset)
    if (!box) return []
    if (box.type !== 'moov') {
      offset += box.end
      continue
    }
    if (box.end - box.start > 16 * 1024 ** 2) return []
    const view = new DataView(await file.slice(offset + box.start, offset + box.end).arrayBuffer())
    const codecs: string[] = []
    for (const track of childBoxes(view, 0, view.byteLength)) {
      if (track.type !== 'trak') continue
      const media = childBox(view, track, 'mdia')
      const handler = childBox(view, media, 'hdlr')
      if (!handler || handler.end - handler.start < 12 || fourCC(view, handler.start + 8) !== 'vide') continue
      const table = childBox(view, childBox(view, media, 'minf'), 'stbl')
      const description = childBox(view, table, 'stsd')
      if (!description || description.end - description.start < 8) return []
      for (const entry of childBoxes(view, description.start + 8, description.end)) codecs.push(entry.type)
    }
    return codecs
  }
  return []
}

async function fetchCoreFile(name: CoreFileName, signal: AbortSignal): Promise<Blob> {
  for (const base of CORE_SOURCES) {
    signal.throwIfAborted()
    const request = new AbortController()
    const abort = () => request.abort()
    const deadline = setTimeout(abort, 75000)
    signal.addEventListener('abort', abort, { once: true })
    try {
      const response = await fetch(base + name, {
        integrity: CORE_FILES[name],
        credentials: 'omit',
        signal: request.signal,
      })
      if (response.ok) {
        const type = name.endsWith('.wasm') ? 'application/wasm' : 'text/javascript'
        return new Blob([await response.blob()], { type })
      }
    } catch {
      signal.throwIfAborted()
    } finally {
      signal.removeEventListener('abort', abort)
      clearTimeout(deadline)
    }
  }
  throw new Error(translateAdmin('d4u.video.encoderFailed'))
}

let videoQueue: Promise<void> = Promise.resolve()

export async function prepareVideo(
  file: File,
  maxBytes: number,
  signal: AbortSignal,
  onStatus: (status: string) => void
): Promise<File> {
  onStatus(translateAdmin('d4u.video.checking'))
  const codecs = await mp4Codecs(file, signal)
  const needsMp4 = /\.mov$/i.test(file.name) || file.type === 'video/quicktime'
  const fits = file.size <= maxBytes
  if (!needsMp4 && fits && codecs.length && codecs.every(codec => OTHER_VIDEO_TAGS.has(codec))) {
    return file
  }
  const shouldEncode = needsMp4 || !fits || codecs.some(codec => HEVC_TAGS.has(codec))
  const work = videoQueue.then(() => encode(file, maxBytes, shouldEncode, signal, onStatus))
  videoQueue = work.then(
    () => undefined,
    () => undefined
  )
  return work
}

async function encode(
  file: File,
  maxBytes: number,
  force: boolean,
  signal: AbortSignal,
  onStatus: (status: string) => void
): Promise<File> {
  signal.throwIfAborted()
  onStatus(translateAdmin('d4u.video.loading'))
  const [{ FFmpeg }, core, wasm] = await Promise.all([
    import('./r2-video-ffmpeg/classes.js'),
    fetchCoreFile('ffmpeg-core.js', signal),
    fetchCoreFile('ffmpeg-core.wasm', signal),
  ])
  signal.throwIfAborted()
  const ffmpeg = new FFmpeg()
  const coreURL = URL.createObjectURL(core)
  const wasmURL = URL.createObjectURL(wasm)
  const cancel = () => ffmpeg.terminate()
  signal.addEventListener('abort', cancel, { once: true })
  try {
    const deadline = setTimeout(cancel, 35000)
    try {
      await ffmpeg.load({ coreURL, wasmURL })
    } finally {
      clearTimeout(deadline)
    }
    signal.throwIfAborted()
    onStatus(translateAdmin('d4u.video.checking'))
    await ffmpeg.createDir('media')
    const input = 'media/input'
    if (!(await ffmpeg.mount('WORKERFS', { blobs: [{ name: 'input', data: file }] }, 'media'))) {
      await ffmpeg.writeFile(input, new Uint8Array(await file.arrayBuffer()))
    }
    const probed = await ffmpeg.ffprobe(
      ['-v', 'error', '-show_entries', 'format=duration:stream=codec_type,codec_name,duration', '-of', 'json', '-o', 'probe.json', input],
      30000
    )
    let probe: ProbeResult
    try {
      // ffmpeg-core 0.12.10 can return -1 after writing a successful probe.
      if (probed > 0) throw new Error('ffprobe failed')
      probe = JSON.parse(await ffmpeg.readFile('probe.json', 'utf8')) as ProbeResult
    } catch {
      throw new Error(translateAdmin('d4u.video.unreadable'))
    }
    const { streams = [], format } = probe
    const videoStreams = streams.filter(stream => stream.codec_type === 'video')
    if (!videoStreams.length) throw new Error(translateAdmin('d4u.video.noTrack'))
    if (!force && !videoStreams.some(stream => stream.codec_name === 'hevc')) return file

    const duration = Number(format?.duration || videoStreams[0].duration)
    if (!Number.isFinite(duration) || duration <= 0) throw new Error(translateAdmin('d4u.video.noDuration'))
    const targetBytes = Math.min(maxBytes, Math.max(256 * 1024, Math.floor(file.size * 0.8)))
    const budget = Math.floor((targetBytes * 8 * 0.9) / duration / 1000)
    const audioKbps = streams.some(stream => stream.codec_type === 'audio')
      ? Math.min(80, Math.max(16, Math.floor(budget * 0.16)))
      : 0
    let videoKbps = Math.min(2400, budget - audioKbps)
    let percent = 0
    ffmpeg.on('progress', ({ progress }) => {
      const next = Math.min(99, Math.floor(progress * 100))
      if (signal.aborted || next <= percent || !Number.isFinite(next)) return
      percent = next
      onStatus(translateAdmin('d4u.video.compressing', { percent }))
    })
    const output = 'compressed.mp4'
    for (let attempt = 0; attempt < 3 && videoKbps >= 16; attempt++) {
      signal.throwIfAborted()
      percent = 0
      onStatus(translateAdmin('d4u.video.compressing', { percent: 0 }))
      const result = await ffmpeg.exec(
        [
          '-i', input, '-map', '0:V:0', '-map', '0:a:0?', '-map_metadata', '-1',
          '-vf', "scale=w='min(1280,iw)':h='min(1280,ih)':force_original_aspect_ratio=decrease:force_divisible_by=2",
          '-fpsmax', '30', '-pix_fmt', 'yuv420p', '-c:v', 'libx264', '-preset', 'veryfast',
          '-b:v', `${videoKbps}k`, '-maxrate', `${videoKbps}k`, '-bufsize', `${2 * videoKbps}k`,
          '-threads', '1', ...(audioKbps ? ['-c:a', 'aac', '-b:a', `${audioKbps}k`] : []),
          '-movflags', '+faststart', output,
        ],
        600000
      )
      if (result !== 0) throw new Error(translateAdmin('d4u.video.compressionFailed'))
      const bytes = await ffmpeg.readFile(output)
      if (!bytes.length) throw new Error(translateAdmin('d4u.video.compressionFailed'))
      if (bytes.length <= targetBytes) {
        return new File([bytes as BlobPart], file.name.replace(/\.[^.]+$/, '') + '.mp4', { type: 'video/mp4' })
      }
      videoKbps = Math.floor(((videoKbps * targetBytes) / bytes.length) * 0.85)
      await ffmpeg.deleteFile(output)
    }
    throw new Error(translateAdmin('d4u.video.compressedTooLarge'))
  } finally {
    signal.removeEventListener('abort', cancel)
    ffmpeg.terminate()
    URL.revokeObjectURL(coreURL)
    URL.revokeObjectURL(wasmURL)
  }
}
