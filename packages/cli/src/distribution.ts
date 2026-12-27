import { createHash } from 'node:crypto'
import { writeFileSync } from 'node:fs'
import { isCatalogCliVersion } from '../../contracts/src/cli-version'
import { cliHeaders } from './cli-headers'

// This module is also bundled into both standalone installers.
function distributionUrl(value: string) {
  const url = new URL(value)
  const local = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)
  if ((url.protocol !== 'https:' && !(local && url.protocol === 'http:')) || url.username || url.password || url.hash)
    throw new Error('Use an HTTPS distribution URL, or localhost for testing')
  return url
}

export function manifestUrl(base: string) {
  const url = distributionUrl(base)
  if (url.search) throw new Error('Unexpected query in distribution base URL')
  return url.href.replace(/\/+$/, '') + '/manifest.json'
}

function parseVersion(version: string) {
  const match = typeof version === 'string' &&
    /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-([a-zA-Z0-9.-]+))?(?:\+([a-zA-Z0-9.-]+))?$/.exec(version)
  if (!match || match[4]?.split('.').some(id => !id || /^0\d+$/.test(id)) || match[5]?.split('.').includes(''))
    throw new Error('Invalid SemVer version in CLI manifest')
  return { core: match.slice(1, 4).map(BigInt), pre: match[4]?.split('.') }
}

export function isNewer(remote: string, current: string) {
  const a = parseVersion(remote), b = parseVersion(current)
  for (let i = 0; i < 3; i++) {
    if (a.core[i] !== b.core[i]) return a.core[i] > b.core[i]
  }
  if (!a.pre || !b.pre) return !a.pre && !!b.pre
  for (let i = 0; i < Math.min(a.pre.length, b.pre.length); i++) {
    const x = a.pre[i], y = b.pre[i]
    if (x === y) continue
    const xn = /^\d+$/.test(x), yn = /^\d+$/.test(y)
    if (xn !== yn) return yn
    return xn ? BigInt(x) > BigInt(y) : x > y
  }
  return a.pre.length > b.pre.length
}

async function download(url: URL, timeout: number, limit: number) {
  const response = await fetch(url, { headers: cliHeaders, redirect: 'error', signal: AbortSignal.timeout(timeout) })
  if (!response.ok || !response.body) {
    await response.body?.cancel()
    throw new Error('CLI download failed: HTTP ' + response.status)
  }
  const chunks: Uint8Array[] = []
  let size = 0
  const reader = response.body.getReader()
  while (true) {
    const { done, value } = await reader.read()
    if (done) return Buffer.concat(chunks)
    size += value.byteLength
    if (size > limit) {
      await reader.cancel()
      throw new Error('CLI download exceeds size limit')
    }
    chunks.push(value)
  }
}

export interface Manifest {
  version: string
  min_version?: string
  upgrade_message?: string
  tarball_url: string
  sha256: string
  min_node?: number
}

export async function readManifest(value: string, timeout = 15000): Promise<Manifest> {
  const url = distributionUrl(value)
  const data = JSON.parse((await download(url, timeout, 64 * 1024)).toString('utf8'))
  parseVersion(data?.version)
  if (data.min_version !== undefined && (!isCatalogCliVersion(data.min_version) || isNewer(data.min_version, data.version)))
    throw new Error('Invalid min_version in CLI manifest')
  if (data.upgrade_message !== undefined && typeof data.upgrade_message !== 'string')
    throw new Error('Invalid upgrade_message in CLI manifest')
  if (typeof data.tarball_url !== 'string') throw new Error('Missing tarball_url in CLI manifest')
  const tarball = distributionUrl(data.tarball_url)
  if (url.protocol === 'https:' && tarball.protocol !== 'https:')
    throw new Error('HTTPS manifest requires an HTTPS tarball')
  if (typeof data.sha256 !== 'string' || !/^[0-9a-f]{64}$/i.test(data.sha256))
    throw new Error('Invalid SHA-256 in CLI manifest')
  return data
}

export async function downloadRelease(manifest: Manifest, path: string) {
  const { version, min_node = 22, tarball_url, sha256 } = manifest
  if (!Number.isSafeInteger(min_node) || Number(process.versions.node.split('.')[0]) < min_node)
    throw new Error('d4u ' + version + ' requires Node.js >= ' + min_node)
  const bytes = await download(distributionUrl(tarball_url), 60000, 1024 * 1024)
  if (createHash('sha256').update(bytes).digest('hex') !== sha256.toLowerCase())
    throw new Error('SHA-256 mismatch for d4u ' + version + '. Installation stopped.')
  writeFileSync(path, bytes, { flag: 'wx', mode: 0o600 })
}
