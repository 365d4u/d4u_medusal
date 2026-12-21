import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, realpathSync } from 'node:fs'
import { delimiter, dirname, join, resolve } from 'node:path'
import { CATALOG_CLI_VIDEO_MAX_BYTES, type CliDomain } from '../../../contracts/src/catalog-cli'
import {
  ADMIN_IMAGE_MAX_EDGE_PX, STOREFRONT_IMAGE_MAX_EDGE_PX, IMAGE_MAX_BYTES, IMAGE_WEBP_QUALITY,
} from '../../../contracts/src/media-upload'

export const MiB = 1024 ** 2
export const quality = Math.round(IMAGE_WEBP_QUALITY * 100)
export const imageEdge = (domain: CliDomain) =>
  domain === 'reviews' ? STOREFRONT_IMAGE_MAX_EDGE_PX : ADMIN_IMAGE_MAX_EDGE_PX
const small = { edge: 720, crf: 26, audio: '96k' }
const large = { edge: 1080, crf: 24, audio: '128k' }
export const retry = { edge: 540, crf: 30, audio: small.audio }
export const profiles = {
  reviews: { ...small, pass: 0, max: IMAGE_MAX_BYTES },
  daily: { ...large, pass: 20 * MiB, max: CATALOG_CLI_VIDEO_MAX_BYTES },
  cover: { ...small, pass: 8 * MiB, max: CATALOG_CLI_VIDEO_MAX_BYTES },
  detail: { ...large, pass: 20 * MiB, max: CATALOG_CLI_VIDEO_MAX_BYTES },
}
export type Slot = keyof typeof profiles
export interface Target { domain: CliDomain; slot?: Slot }
export const limit = ({ slot }: Target) => slot ? profiles[slot].max : IMAGE_MAX_BYTES
export const edge = ({ domain, slot }: Target) => slot ? profiles[slot].edge : imageEdge(domain)
export const imageRecipe = (size: number) => 'webp-' + size + '-q' + quality
export const videoRecipe = (spec: typeof small) => 'mp4-' + spec.edge + '-crf' + spec.crf + '-' + spec.audio
export const recipes = new Map([
  ...[ADMIN_IMAGE_MAX_EDGE_PX, STOREFRONT_IMAGE_MAX_EDGE_PX].map(n => [imageRecipe(n), n] as const),
  ...[small, large, retry].map(s => [videoRecipe(s), s.edge] as const),
])

export const digest = (data: Buffer | string) => createHash('sha256').update(data).digest('hex')
export const sharp = (): typeof import('sharp') => require('sharp')
export const ffmpeg = process.env.D4U_FFMPEG_PATH || 'ffmpeg'
const available = (cmd: string) => spawnSync(cmd, ['-version'], {
  timeout: 5000, stdio: 'ignore', windowsHide: true,
}).status === 0

function probePath() {
  if (process.env.D4U_FFPROBE_PATH) return process.env.D4U_FFPROBE_PATH
  const exe = process.platform === 'win32' ? '.exe' : ''
  const name = exe && !ffmpeg.toLowerCase().endsWith(exe) ? ffmpeg + exe : ffmpeg
  const candidates = /[/\\]/.test(name) ? [resolve(name)] :
    (process.env.PATH ?? '').split(delimiter).filter(Boolean).map(dir => join(dir, name))
  const binary = candidates.find(existsSync)
  if (binary) {
    for (const path of new Set([binary, realpathSync(binary)])) {
      const sibling = join(dirname(path), 'ffprobe' + exe)
      if (existsSync(sibling) && available(sibling)) return sibling
    }
  }
  return 'ffprobe'
}
export const ffprobe = () => resolvedProbe ??= probePath()
let resolvedProbe: string | undefined

export function mediaTools() {
  const tools = { sharp: false, ffmpeg: available(ffmpeg), ffprobe: available(ffprobe()) }
  try { tools.sharp = typeof sharp() === 'function' } catch { /* Reported in preflight */ }
  return tools
}
export type Tools = ReturnType<typeof mediaTools>
