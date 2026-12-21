import type { Asset } from './inspect'

export type Decision = 'encoded' | 'prebuilt_reused' | 'url_cache_hit' | 'gif_passthrough' | 'legacy_passthrough' | 'remote' | 'failed'
export interface MediaReport {
  handle: string; name: string; before_bytes: number; after_bytes: number
  content_type: string; action: string; cached: boolean
  decision: Decision; reason: string; verified: boolean; uploaded: boolean; output?: string
}

export function report(handle: string, name: string, decision: Decision, reason: string, file?: Asset): MediaReport {
  return { handle, name, decision, reason, before_bytes: file?.size ?? 0, after_bytes: 0,
    content_type: file?.type ?? '', action: decision, cached: false, verified: false, uploaded: false }
}

export class MediaRun {
  media: MediaReport[] = []
  imageEncodes = 0
  videoEncodes = 0
  puts = 0

  get summary() {
    const counts: Record<Decision, number> = { encoded: 0, prebuilt_reused: 0, url_cache_hit: 0,
      gif_passthrough: 0, legacy_passthrough: 0, remote: 0, failed: 0 }
    for (const row of this.media) counts[row.decision]++
    return { ...counts, image_encodes: this.imageEncodes, video_encodes: this.videoEncodes,
      encode_calls: this.imageEncodes + this.videoEncodes, put_count: this.puts }
  }

  result() { return { media: this.media, summary: this.summary } }

  print() {
    const s = this.summary
    console.log('Media: reused ' + s.prebuilt_reused + ', cached ' + s.url_cache_hit +
      ', encoded ' + s.encoded + ', GIF ' + s.gif_passthrough + ', legacy ' + s.legacy_passthrough +
      ', remote ' + s.remote + ', failed ' + s.failed + ' (encode calls ' + s.encode_calls + ', PUT ' + s.put_count + ')')
  }
}
