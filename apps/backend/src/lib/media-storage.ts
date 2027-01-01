import type { LocalFileServiceOptions, S3FileServiceOptions } from '@medusajs/framework/types'
import { contentMediaUrl, optimizedReviewUrl } from '../shared/contracts/content-cli'
import { cosFileOptions } from './cos-media'

const publicOrigin = 'https://img.3654u.top'
const prefixes = { test: 'test_c365/medusa/', production: 'c365/medusa/' } as const
const privatePrefixes = { test: 'test_c365/medusa-private/', production: 'c365/medusa-private/' } as const
type Environment = keyof typeof prefixes

// The production default is R2 even when MEDUSA_MEDIA_PROVIDER is unset.
export function allowReviewMediaRelay(env: NodeJS.ProcessEnv = process.env) {
  if (env.NODE_ENV === 'production' || env.BUSINESS_ENVIRONMENT === 'production') return false
  return env.MEDUSA_MEDIA_PROVIDER === 'local' ||
    (env.MEDUSA_MEDIA_PROVIDER === 'cos' && env.ALLOW_REVIEW_MEDIA_RELAY === 'true')
}

export type R2FileOptions = {
  publicFiles: S3FileServiceOptions
  privateFiles?: S3FileServiceOptions
  existingLocalFiles?: LocalFileServiceOptions
}

function required(env: NodeJS.ProcessEnv, name: string) {
  const value = env[name]
  if (!value || !value.trim()) throw new Error(name + ' is required for Medusa file storage')
  return value
}

function environment(env: NodeJS.ProcessEnv): Environment {
  const value = env.BUSINESS_ENVIRONMENT
  if (value !== 'test' && value !== 'production') {
    throw new Error('BUSINESS_ENVIRONMENT must be test or production for R2')
  }
  const expected = value === 'test'
    ? ['testmedusa.365d4u.com', 'localhost', '127.0.0.1']
    : ['medusa.365d4u.com', 'www.365d4u.com', '365d4u.com']
  for (const key of ['STOREFRONT_URL', 'PUBLIC_BACKEND_URL']) {
    if (!env[key] && (key !== 'STOREFRONT_URL' || value === 'test')) continue
    let origin: URL
    try {
      origin = new URL(required(env, key))
    } catch {
      throw new Error(key + ' must match the R2 business environment')
    }
    if (!expected.includes(origin.hostname) ||
        (!['localhost', '127.0.0.1'].includes(origin.hostname) && origin.protocol !== 'https:')) {
      throw new Error(key + ' must match the R2 business environment')
    }
  }
  return value
}

function r2Location(env: NodeJS.ProcessEnv) {
  const stage = environment(env)
  const fileUrl = env.R2_PUBLIC_URL || publicOrigin
  if (fileUrl !== publicOrigin && fileUrl !== publicOrigin + '/') {
    throw new Error('R2_PUBLIC_URL must be ' + publicOrigin)
  }
  if (env.R2_PREFIX && env.R2_PREFIX !== prefixes[stage]) {
    throw new Error('R2_PREFIX must match the Medusa business environment')
  }
  return { stage, fileUrl: publicOrigin, prefix: prefixes[stage] }
}

function bucketName(env: NodeJS.ProcessEnv, name: string) {
  const bucket = required(env, name)
  if (!/^[a-z0-9][a-z0-9-]{1,61}[a-z0-9]$/.test(bucket)) {
    throw new Error(name + ' must be a valid R2 bucket name')
  }
  return bucket
}

export function r2FileOptions(env: NodeJS.ProcessEnv = process.env): R2FileOptions {
  const location = r2Location(env)
  const endpoint = required(env, 'R2_ENDPOINT').replace(/\/$/, '')
  if (!/^https:\/\/[a-f0-9]{32}\.r2\.cloudflarestorage\.com$/.test(endpoint)) {
    throw new Error('R2_ENDPOINT must be the HTTPS Cloudflare account S3 endpoint')
  }
  const shared = {
    region: 'auto',
    endpoint,
    acl: false as const,
    additional_client_config: {
      forcePathStyle: true,
      requestChecksumCalculation: 'WHEN_REQUIRED',
      responseChecksumValidation: 'WHEN_REQUIRED',
    },
  }
  const publicFiles: S3FileServiceOptions = {
    ...shared,
    file_url: location.fileUrl,
    access_key_id: required(env, 'R2_ACCESS_KEY_ID'),
    secret_access_key: required(env, 'R2_SECRET_ACCESS_KEY'),
    bucket: bucketName(env, 'R2_BUCKET'),
    prefix: location.prefix,
  }
  const privateKeys = ['R2_PRIVATE_BUCKET', 'R2_PRIVATE_ACCESS_KEY_ID', 'R2_PRIVATE_SECRET_ACCESS_KEY']
  const hasPrivateR2 = privateKeys.some(key => env[key])
  const existingProvider = env.MEDUSA_NONMEDIA_PROVIDER
  if (existingProvider && existingProvider !== 'medusa-local') {
    throw new Error('MEDUSA_NONMEDIA_PROVIDER must be medusa-local when set')
  }
  if (existingProvider === 'medusa-local') {
    if (hasPrivateR2) throw new Error('Configure one Medusa nonmedia backend')
    // Match the options of Medusa's existing implicit default file provider.
    return { publicFiles, existingLocalFiles: {} }
  }
  if (!hasPrivateR2) return { publicFiles }

  const bucket = bucketName(env, 'R2_PRIVATE_BUCKET')
  if (bucket === publicFiles.bucket) throw new Error('R2_PRIVATE_BUCKET must differ from R2_BUCKET')
  return {
    publicFiles,
    privateFiles: {
      ...shared,
      file_url: endpoint + '/' + bucket,
      access_key_id: required(env, 'R2_PRIVATE_ACCESS_KEY_ID'),
      secret_access_key: required(env, 'R2_PRIVATE_SECRET_ACCESS_KEY'),
      bucket,
      prefix: privatePrefixes[location.stage],
      cache_control: 'private, no-store',
    },
  }
}

function provider(env: NodeJS.ProcessEnv) {
  const value = env.MEDUSA_MEDIA_PROVIDER || 'r2'
  if (value !== 'r2' && value !== 'cos') {
    throw new Error('MEDUSA_MEDIA_PROVIDER must be r2 or cos')
  }
  return value
}

export function mediaFileProvider(env: NodeJS.ProcessEnv = process.env) {
  if (provider(env) === 'cos') {
    return { resolve: './src/modules/cos-file', id: 'cos', options: cosFileOptions(env) }
  }
  return { resolve: './src/modules/r2-file', id: 'r2', options: r2FileOptions(env) }
}

export function publicMediaLocation(env: NodeJS.ProcessEnv = process.env): { fileUrl: string; prefix: string } {
  if (provider(env) === 'r2') {
    const { fileUrl, prefix } = r2Location(env)
    return { fileUrl, prefix }
  }
  const url = new URL(required(env, 'COS_PUBLIC_URL'))
  const prefix = required(env, 'COS_PREFIX')
  if (url.protocol !== 'https:' || url.pathname !== '/' || url.search || url.hash ||
      url.username || url.password || !/^(?:[a-zA-Z0-9_-]+\/)+$/.test(prefix)) {
    throw new Error('Invalid COS public media location')
  }
  return { fileUrl: url.origin, prefix }
}

export function validCliMedia(url: string, env = process.env) {
  if (!contentMediaUrl(url)) return false
  if (url.startsWith('https://img.365d4u.com/')) return true
  try {
    const { fileUrl, prefix, stage } = r2Location(env)
    return url.startsWith(fileUrl + '/' + prefix) || (stage === 'production' && optimizedReviewUrl(url))
  } catch {
    return false
  }
}

export function validReviewMedia(media: { type?: unknown; url?: unknown } | undefined, env = process.env) {
  if (!media || (media.type !== 'image' && media.type !== 'video') || typeof media.url !== 'string') return false
  try {
    const { fileUrl, prefix } = publicMediaLocation(env)
    if (env.BUSINESS_ENVIRONMENT === 'production' && optimizedReviewUrl(media.url))
      return media.type === (media.url.endsWith('.mp4') ? 'video' : 'image')
    const base = fileUrl + '/' + prefix
    if (!media.url.startsWith(base)) return false
    const filename = media.url.slice(base.length)
    const match = /^review-[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}-[0-9A-HJKMNP-TV-Z]{26}\.(jpg|png|webp|gif|mp4)$/.exec(filename)
    return !!match && match[0] === filename && media.type === (match[1] === 'mp4' ? 'video' : 'image')
  } catch {
    return false
  }
}
