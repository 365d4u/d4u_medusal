import { GetObjectCommand, PutObjectCommand } from '@aws-sdk/client-s3'
import { getSignedUrl } from '@aws-sdk/s3-request-presigner'
import { r2FileOptions } from '../media-storage'
import { openR2Storage } from '../r2-direct-upload'
import { SITE_PUBLISH_MAX_ARCHIVE_BYTES } from '../../shared/contracts/site-publish'
import { GuardrailError, sha256 } from './guardrails'

export const urlTTL = 600
export class SiteUnavailable extends Error {}

export function privateArchives() {
  let storage: ReturnType<typeof openR2Storage>
  try {
    const config = r2FileOptions().privateFiles
    if (!config) throw new Error()
    storage = openR2Storage(config)
  } catch {
    throw new SiteUnavailable('Private site storage requires R2_PRIVATE_BUCKET and private R2 credentials')
  }
  const { client, bucket, prefix } = storage
  const object = (key: string) => {
    if (!/^site\/(?:uploads|snapshots)\/[\w-]+\.tar\.gz$/.test(key)) throw new SiteUnavailable('Invalid site object key')
    return { Bucket: bucket, Key: prefix + key }
  }
  return {
    async upload(key: string, bytes: number, hash: string) {
      // Bind declared SHA-256 as signed metadata. The worker always hashes the downloaded bytes.
      const required_headers: Record<string, string> = { 'content-type': 'application/gzip', 'content-length': String(bytes),
        'if-none-match': '*', 'x-amz-meta-sha256': hash }
      const upload_url = await getSignedUrl(client, new PutObjectCommand({
        ...object(key), ContentType: 'application/gzip', ContentLength: bytes, IfNoneMatch: '*', Metadata: { sha256: hash },
      }), { expiresIn: urlTTL, signableHeaders: new Set(Object.keys(required_headers)),
        unhoistableHeaders: new Set(['x-amz-meta-sha256']) })
      return { upload_url, required_headers }
    },
    download(key: string) {
      return getSignedUrl(client, new GetObjectCommand(object(key)), { expiresIn: urlTTL })
    },
    async read(key: string, bytes: number, hash: string) {
      const mismatch = () => new GuardrailError([{ file: 'archive', rule_code: 'INVALID_ARCHIVE_PATH',
        message: 'Archive size or SHA-256 does not match registration' }])
      if (bytes < 1 || bytes > SITE_PUBLISH_MAX_ARCHIVE_BYTES) throw mismatch()
      const { Body, ContentLength } = await client.send(new GetObjectCommand(object(key)), { abortSignal: AbortSignal.timeout(30000) })
      if (!Body || ContentLength !== bytes) {
        if (Body && 'destroy' in Body) Body.destroy()
        throw mismatch()
      }
      const body = Buffer.from(await Body.transformToByteArray())
      if (body.length !== bytes || sha256(body) !== hash) throw mismatch()
      return body
    },
    async snapshot(key: string, body: Buffer) {
      await client.send(new PutObjectCommand({ ...object(key), Body: body, ContentType: 'application/gzip',
        IfNoneMatch: '*', Metadata: { sha256: sha256(body) } }), { abortSignal: AbortSignal.timeout(30000) })
    },
  }
}
export type Archives = ReturnType<typeof privateArchives>
