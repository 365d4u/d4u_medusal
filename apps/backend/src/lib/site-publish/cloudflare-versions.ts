import { extname } from 'node:path'
import { sha256, type Files } from './guardrails'
import { SiteUnavailable } from './storage'

const mime: Record<string,string> = {
  html: 'text/html; charset=utf-8', js: 'text/javascript', mjs: 'text/javascript', css: 'text/css',
  json: 'application/json', svg: 'image/svg+xml', webp: 'image/webp', png: 'image/png', jpeg: 'image/jpeg',
  jpg: 'image/jpeg', avif: 'image/avif', gif: 'image/gif', ico: 'image/x-icon', txt: 'text/plain',
  woff: 'font/woff', woff2: 'font/woff2', ttf: 'font/ttf', xml: 'application/xml', mp4: 'video/mp4',
}
const failure = () => new SiteUnavailable('Cloudflare Workers API failed')
function identifier(value: string) {
  if (typeof value !== 'string' || !/^[\w-]{1,128}$/.test(value)) throw failure()
  return value
}

export function cloudflareVersions(env = process.env, request = fetch) {
  const { CF_ACCOUNT_ID: account, CF_SITE_API_TOKEN: token, CF_SITE_WORKER_NAME: worker } = env
  if (!account || !token?.trim() || !worker || !/^[a-z0-9-]+$/.test(worker) || !/^[\w-]+$/.test(account))
    throw new SiteUnavailable('Configure CF_SITE_API_TOKEN, CF_ACCOUNT_ID and CF_SITE_WORKER_NAME')
  const base = 'https://api.cloudflare.com/client/v4/accounts/' + account + '/workers'
  const script = '/scripts/' + worker
  async function api<T>(path: string, body?: FormData | object, bearer = token): Promise<T> {
    const form = body instanceof FormData
    try {
      const response = await request(base + path, {
        method: body ? 'POST' : 'GET', redirect: 'error', signal: AbortSignal.timeout(30000),
        headers: { Authorization: 'Bearer ' + bearer, ...(body && !form && { 'Content-Type': 'application/json' }) },
        body: form ? body : JSON.stringify(body),
      })
      if (!response.ok) throw failure()
      const data = await response.json() as { success: boolean, result: T }
      if (!data.success || !data.result) throw failure()
      return data.result
    } catch { throw failure() }
  }

  return {
    async deployVersion(versionId: string) {
      const deployment = await api<{id: string}>(script + '/deployments', {
        strategy: 'percentage', versions: [{ version_id: identifier(versionId), percentage: 100 }],
      })
      return identifier(deployment.id)
    },
    async uploadPreviewVersion(files: Files) {
      if (!files.size) throw new SiteUnavailable('Empty Astro output')
      const assets = new Map<string, { data: Buffer, type: string }>()
      const manifest: Record<string, { hash: string, size: number }> = {}
      for (const [file, data] of files) {
        const ext = extname(file).slice(1).toLowerCase()
        const hash = sha256(Buffer.concat([data, Buffer.from('.' + ext)])).slice(0, 32)
        manifest['/' + file] = { hash, size: data.length }
        assets.set(hash, { data, type: mime[ext] ?? 'application/octet-stream' })
      }
      const { subdomain } = await api<{subdomain: string}>('/subdomain')
      if (!subdomain || !/^[a-z0-9-]+$/.test(subdomain)) throw failure()
      const { buckets, jwt } = await api<{buckets: string[][], jwt: string}>(script + '/assets-upload-session', { manifest })
      if (!jwt || !Array.isArray(buckets)) throw failure()
      let completion = buckets.length ? undefined : jwt
      for (const hashes of buckets) {
        const bucket = new FormData()
        for (const hash of hashes) {
          const asset = assets.get(hash)
          if (!asset) throw failure()
          bucket.append(hash, new Blob([asset.data.toString('base64')], { type: asset.type }), hash)
        }
        completion = (await api<{jwt?: string}>('/assets/upload?base64=true', bucket, jwt)).jwt
      }
      if (!completion) throw failure()
      // Assets-only Worker, matching apps/lp/wrangler.jsonc. Never PUT the live script.
      const form = new FormData()
      form.append('metadata', JSON.stringify({ compatibility_date: '2026-01-01',
        assets: { jwt: completion, config: { html_handling: 'auto-trailing-slash', not_found_handling: '404-page' } } }))
      const version = await api<{id: string}>(script + '/versions', form)
      const id = identifier(version.id)
      return { cf_version_id: id,
        preview_url: 'https://' + id.slice(0, 8) + '-' + worker + '.' + subdomain + '.workers.dev/lp/?__no_track=1' }
    },
  }
}
