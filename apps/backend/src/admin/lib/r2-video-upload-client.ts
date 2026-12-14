import { translateAdmin } from './admin-i18n'

const MiB = 1024 * 1024
const maxSourceBytes = 50 * MiB

export interface UploadR2VideoOptions {
  endpoint: string
  maxBytes: number
  onStatus: (status: string) => void
  signal?: AbortSignal
}

export interface UploadR2VideoResult {
  url: string
  type: 'video'
}

function isMp4OrMov(file: File): boolean {
  return /\.(mp4|m4v|mov)$/i.test(file.name) || /^video\/(mp4|quicktime|x-m4v)$/i.test(file.type)
}

async function jsonResponse(response: Response): Promise<Record<string, any>> {
  const data = await response.json().catch(() => ({}))
  if (!response.ok) throw new Error((data as any).message || translateAdmin('d4u.video.uploadFailed'))
  return data as Record<string, any>
}

function putVideo(file: File, url: string, signal: AbortSignal, onStatus: (status: string) => void): Promise<void> {
  const target = new URL(url)
  if (target.protocol !== 'https:' || !/^[a-f0-9]{32}\.r2\.cloudflarestorage\.com$/.test(target.hostname)) {
    throw new Error(translateAdmin('d4u.video.addressUnavailable'))
  }
  return new Promise<void>((resolve, reject) => {
    signal.throwIfAborted()
    const request = new XMLHttpRequest()
    const cancel = () => request.abort()
    request.open('PUT', url)
    request.timeout = 5 * 60 * 1000
    request.setRequestHeader('Content-Type', 'video/mp4')
    request.upload.onprogress = event => {
      if (event.lengthComputable) {
        onStatus(
          translateAdmin('d4u.video.uploadingProgress', {
            percent: Math.floor((100 * event.loaded) / event.total),
          })
        )
      }
    }
    request.onload = () =>
      request.status >= 200 && request.status < 300
        ? resolve()
        : reject(new Error(translateAdmin('d4u.video.rejected')))
    request.onerror = () => reject(new Error(translateAdmin('d4u.video.unreachable')))
    request.ontimeout = () => reject(new Error(translateAdmin('d4u.video.timeout')))
    request.onabort = () => reject(signal.reason || new Error(translateAdmin('d4u.video.canceled')))
    signal.addEventListener('abort', cancel, { once: true })
    request.onloadend = () => signal.removeEventListener('abort', cancel)
    try {
      request.send(file)
    } catch (error) {
      signal.removeEventListener('abort', cancel)
      reject(error)
    }
  })
}

export async function uploadR2Video(
  file: File,
  { endpoint, maxBytes, onStatus, signal = AbortSignal.timeout(12 * 60 * 1000) }: UploadR2VideoOptions
): Promise<UploadR2VideoResult> {
  if (!isMp4OrMov(file)) throw new Error(translateAdmin('d4u.video.chooseMp4OrMov'))
  if (!file.size || file.size > maxSourceBytes) throw new Error(translateAdmin('d4u.video.max50Mb'))
  const { prepareVideo } = await import('./r2-video-encode.js')
  const prepared = await prepareVideo(file, maxBytes, signal, onStatus)
  if (prepared.size <= 0 || prepared.size > maxBytes) {
    throw new Error(translateAdmin('d4u.video.compressedTooLarge'))
  }
  const command = (action: Record<string, unknown>) =>
    fetch(endpoint, {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(action),
      signal: AbortSignal.any([signal, AbortSignal.timeout(45_000)]),
    }).then(jsonResponse)

  onStatus(translateAdmin('d4u.video.starting'))
  const { url, receipt } = await command({ action: 'prepare', bytes: prepared.size })
  if (typeof url !== 'string' || typeof receipt !== 'string') {
    throw new Error(translateAdmin('d4u.video.addressUnavailable'))
  }
  onStatus(translateAdmin('d4u.video.uploadingProgress', { percent: 0 }))
  await putVideo(prepared, url, signal, onStatus)
  onStatus(translateAdmin('d4u.video.confirming'))
  const result = await command({ action: 'complete', receipt })
  if (
    result.type !== 'video' ||
    typeof result.url !== 'string' ||
    new URL(result.url).origin !== 'https://img.3654u.top'
  ) {
    throw new Error(translateAdmin('d4u.video.unplayable'))
  }
  return { url: result.url, type: 'video' }
}
