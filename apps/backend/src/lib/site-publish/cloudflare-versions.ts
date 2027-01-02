import { extname } from 'node:path'
import { sha256, type Files } from './guardrails'
import { SiteUnavailable } from './storage'

const mime: Record<string,string> = {
  html: 'text/html; charset=utf-8', js: 'text/javascript', mjs: 'text/javascript', css: 'text/css',
  json: 'application/json', svg: 'image/svg+xml', webp: 'image/webp', png: 'image/png', jpeg: 'image/jpeg',
  jpg: 'image/jpeg', avif: 'image/avif', gif: 'image/gif', ico: 'image/x-icon', txt: 'text/plain',
  woff: 'font/woff', woff2: 'font/woff2', ttf: 'font/ttf', xml: 'application/xml', mp4: 'video/mp4',
}
export class DeploymentRejected extends SiteUnavailable {}
const failure = () => new SiteUnavailable('Cloudflare Workers API failed')
function identifier(value: string) {
  if (typeof value !== 'string' || !/^[\w-]{1,128}$/.test(value)) throw failure()
  return value
}

export function cloudflareVersions(env = process.env, request = fetch) {
  const { CF_ACCOUNT_ID: account, CF_SITE_API_TOKEN: token, CF_SITE_WORKER_NAME: worker } = env
  if (!account || !token?.trim() || worker !== 'd4u-site' || !/^[\w-]+$/.test(account))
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
      if (path === script + '/deployments' && body && response.status >= 400 && response.status < 500 && response.status !== 408)
        throw new DeploymentRejected('Cloudflare rejected the deployment')
      if (!response.ok) throw failure()
      const data = await response.json() as { success: boolean, result: T }
      if (!data.success || !data.result) throw failure()
      return data.result
    } catch (error) {
      if (error instanceof DeploymentRejected) throw error
      throw failure()
    }
  }

  return {
    async currentDeployment() {
      type Deployment = { id: string, annotations?: Record<string,string>, versions: { version_id: string, percentage: number }[] }
      const { deployments } = await api<{ deployments: Deployment[] }>(script + '/deployments')
      const active = deployments[0]
      if (!active || active.versions.length !== 1 || active.versions[0].percentage !== 100) throw failure()
      return { id: identifier(active.id), version: identifier(active.versions[0].version_id),
        marker: active.annotations?.['workers/message'] }
    },
    async deployVersion(versionId: string, marker: string) {
      const deployment = await api<{id: string}>(script + '/deployments', {
        annotations: { 'workers/message': marker },
        strategy: 'percentage', versions: [{ version_id: identifier(versionId), percentage: 100 }],
      })
      return identifier(deployment.id)
    },
    async uploadPreviewVersion(files: Files, modules: Files) {
      if (!modules.has('index.js')) throw new SiteUnavailable('Missing SSR Worker module')
      if (!files.size) throw new SiteUnavailable('Empty Astro output')
      const assets = new Map<string, { data: Buffer, type: string }>()
      const manifest: Record<string, { hash: string, size: number }> = {}
      for (const [file, data] of files) {
        if (file === '_routes.json' || file === '_worker.js' || file.startsWith('_worker.js/')) throw failure()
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
      const form = new FormData()
      form.append('metadata', JSON.stringify({
        main_module: 'index.js', compatibility_date: '2026-01-01', compatibility_flags: ['nodejs_compat'],
        bindings: [{ name: 'ASSETS', type: 'assets' }], assets: { jwt: completion },
      }))
      for (const [path, bytes] of modules) {
        if (!/^[\w@./-]+\.(?:m?js|wasm)$/.test(path) || path.split('/').some(p => !p || p.startsWith('.')))
          throw new SiteUnavailable('Unsupported Worker module')
        const type = path.endsWith('.wasm') ? 'application/wasm' : 'application/javascript+module'
        form.append(path, new Blob([new Uint8Array(bytes)], { type }), path)
      }
      const version = await api<{id: string}>(script + '/versions', form)
      const id = identifier(version.id)
      return { cf_version_id: id,
        preview_url: 'https://' + id.slice(0, 8) + '-' + worker + '.' + subdomain + '.workers.dev/?__no_track=1' }
    },
  }
}
