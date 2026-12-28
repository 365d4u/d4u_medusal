import { randomUUID } from 'node:crypto'
import { constants, createReadStream } from 'node:fs'
import { appendFile, open, realpath, stat } from 'node:fs/promises'
import { request as httpRequest } from 'node:http'
import { request as httpsRequest } from 'node:https'
import { join } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { isProtected, mediaType, orderNumber, stages } from './classifier.mjs'
import { paths } from './compressor.mjs'
import { parallel } from './pds-client.mjs'
import { withDrive, checkpoints, digest, load, save } from './state.mjs'

const cache = 'public, max-age=31536000, immutable'
const pair = row => row.order_no + ':' + row.stage
const validStatus = new Set(['ready', 'committed', 'already_committed', 'skipped_ineligible_order',
  'skipped_protected_admin_stage', 'needs_review_hidden_stage', 'skipped_existing_other_source',
  'needs_review_ownership', 'needs_review_version', 'needs_review_capacity', 'needs_review_existing_legacy_media',
  'conflict_replan_required'])
const invalid = () => { throw new Error('Invalid import response') }
const count = value => Number.isSafeInteger(value) && value >= 0 ? value : invalid()

function endpoint(value) {
  const url = URL.parse(value)
  if (!url || url.username || url.password || url.hash || (url.protocol !== 'https:' &&
    !(url.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)))) {
    throw new Error('Invalid push arguments')
  }
  return url
}

export function importClient(apiBase, tokenEnv) {
  const base = endpoint(apiBase)
  if (base.search || base.pathname !== '/') throw new Error('Invalid push arguments')
  const token = process.env[tokenEnv]
  if (!token) throw new Error('Missing IAM credential')
  return {
    origin: base.origin,
    async post(action, body) {
      let response
      try {
        response = await fetch(base.origin + '/admin/order-media/pds-import/' + action, {
          method: 'POST', redirect: 'error', signal: AbortSignal.timeout(900000),
          headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
          body: JSON.stringify(body),
        })
        if (response.ok) return await response.json()
        await response.body?.cancel()
      } catch { throw new Error('Import unavailable') }
      throw new Error('Import HTTP ' + response.status)
    },
  }
}

async function verifiedFile(root, row, checkpoint) {
  const { r2_sha256: hash, size_processed: bytes } = checkpoint
  const type = mediaType(row.original_name)
  if (!type || !/^[0-9a-f]{64}$/.test(hash) || !Number.isSafeInteger(bytes) || bytes <= 0 ||
    bytes > (type === 'image' ? 15 : 100) * 1024 ** 2) throw new Error('Invalid processed file')
  const { local, r2_key } = paths(row.stage, hash, type === 'image' ? 'webp' : 'mp4')
  if (checkpoint.r2_key !== r2_key) throw new Error('Invalid processed path')
  const path = join(root, local)
  // Check the canonical file and all ancestors, including the processed/ directory.
  if (await realpath(path) !== path) throw new Error('Invalid processed path')
  const info = await stat(path)
  if (!info.isFile() || info.size !== bytes || await digest(path) !== hash) throw new Error('Processed file mismatch')
  const file = await open(path, 'r')
  try {
    const prefix = Buffer.alloc(12)
    const { bytesRead } = await file.read(prefix, 0, prefix.length, 0)
    const valid = type === 'image'
      ? prefix.toString('ascii', 0, 4) === 'RIFF' && prefix.toString('ascii', 8, 12) === 'WEBP'
      : prefix.toString('ascii', 4, 8) === 'ftyp'
    if (bytesRead !== prefix.length || !valid) throw new Error('Invalid processed file')
  } finally { await file.close() }
  const item = {
    order_no: row.order_no, stage: row.stage, media_type: type, byte_size: bytes, content_sha256: hash,
    width: checkpoint.width, height: checkpoint.height, duration_sec: checkpoint.duration_sec,
    source_file_id: row.file_id, source_revision_id: row.revision_id ?? null, source_sha1: row.pds_sha1 ?? null,
    source_created_at: row.source_created_at, source_updated_at: row.source_updated_at ?? null,
    version_hint: row.version_hint ?? null,
  }
  return { item, path, r2_key }
}

export async function candidates({ root, manifest, protectedSet, orders, limitOrders, concurrency }) {
  const { items, drive_id } = await load(manifest)
  const blocked = new Set(protectedSet)
  for (const row of items) if (row.decision === 'protected_admin_stage')
    blocked.add(row.order_no.trim().toUpperCase() + ':' + row.stage.trim().toLowerCase())
  const state = await checkpoints(root, { readOnly: true })
  const selected = new Set(), protectedPairs = new Set(), incomplete = new Set(), pending = []
  for (const row of items) {
    if (orders && !orders.includes(row.order_no)) continue
    if (row.decision !== 'include' && row.decision !== 'protected_admin_stage') continue
    if (!row.order_no || orderNumber(row.order_no) !== row.order_no || !stages.includes(row.stage))
      throw new Error('Invalid manifest item')
    if (isProtected(blocked, row.order_no, row.stage)) { protectedPairs.add(pair(row)); continue }
    if (!selected.has(row.order_no) && selected.size >= limitOrders) continue
    selected.add(row.order_no)
    if (!/^[\w-]+$/.test(row.file_id) || !(row.pds_sha1 || row.revision_id) ||
      (row.pds_sha1 && !/^[a-f0-9]{40}$/i.test(row.pds_sha1)) ||
      (row.revision_id && !/^[\w-]+$/.test(row.revision_id))) throw new Error('Invalid manifest item')
    const checkpoint = state.get(withDrive(row, drive_id))
    const matches = checkpoint && (row.pds_sha1 ? checkpoint.pds_sha1 === row.pds_sha1 :
      checkpoint.revision_id === row.revision_id)
    if (!matches) incomplete.add(pair(row))
    else pending.push({ row, checkpoint })
  }
  // Do not replace an entire gallery with just the subset whose sync finished.
  const ready = pending.filter(({ row }) => !incomplete.has(pair(row)))
  const dir = await realpath(root), files = []
  await parallel([...ready.entries()], concurrency, async ([i, { row, checkpoint }]) => {
    files[i] = await verifiedFile(dir, row, checkpoint)
  })
  return { files, incomplete: incomplete.size, protectedStages: protectedPairs.size }
}

function sendPut(url, headers, path) {
  const request = url.protocol === 'https:' ? httpsRequest : httpRequest
  return new Promise((resolve, reject) => {
    const input = createReadStream(path, { flags: constants.O_RDONLY | constants.O_NOFOLLOW })
    const req = request(url, { method: 'PUT', headers, agent: false, signal: AbortSignal.timeout(900000) }, res => {
      res.resume()
      resolve(res.statusCode)
    })
    req.once('error', reject)
    req.once('close', () => input.destroy())
    input.once('error', error => req.destroy(error))
    input.pipe(req)
  })
}

export async function upload(file, object, wait = sleep) {
  const url = endpoint(object.upload_url)
  const headers = {
    'Content-Type': file.item.media_type === 'image' ? 'image/webp' : 'video/mp4',
    'Cache-Control': cache, 'If-None-Match': '*',
  }
  if (Object.entries(headers).some(([k, v]) => object.headers?.[k] !== v)) invalid()
  headers['Content-Length'] = file.item.byte_size
  if (await realpath(file.path) !== file.path || (await stat(file.path)).size !== file.item.byte_size ||
    await digest(file.path) !== file.item.content_sha256) throw new Error('Processed file mismatch')
  for (let attempt = 0; attempt < 5; attempt++) {
    const status = await sendPut(url, headers, file.path).catch(() => 0)
    if (status === 412) return 'reused'
    if (status >= 200 && status < 300) return 'uploaded'
    if (status && status !== 429 && status < 500) throw new Error('Upload HTTP ' + status)
    if (attempt < 4) await wait(500 * 2 ** attempt)
  }
  throw new Error('Upload failed')
}

// Never split an order across plans. Bound both the request size and token lifetime.
function batches(files) {
  const orders = Map.groupBy(files, file => file.item.order_no)
  const result = []
  let batch = [], size = 0
  for (const group of orders.values()) {
    if (group.length > 2500) throw new Error('Invalid manifest item')
    if (size === 50 || batch.length + group.length > 2500) {
      result.push(batch)
      batch = []
      size = 0
    }
    batch.push(...group)
    size++
  }
  if (batch.length) result.push(batch)
  return result
}

async function transfer(client, ready, files, concurrency) {
  const reused = new Set()
  const expected = new Set(ready.flatMap(d => d.r2_keys))
  if (!expected.size) return reused
  const { objects } = await client.post('presign', { plan_tokens: ready.map(d => d.plan_token) })
  for (const object of objects) if (!expected.delete(object.r2_key)) invalid()
  if (expected.size) invalid()
  await parallel(objects, concurrency, async object => {
    const key = object.r2_key
    if (object.status === 'already_exists') reused.add(key)
    else if (object.status !== 'upload') invalid()
    else if (await upload(files.get(key), object) === 'reused') reused.add(key)
  })
  return reused
}

export async function push(options) {
  const { root, apply, report, apiBase, tokenEnv, batchId = randomUUID(), concurrency } = options
  const client = importClient(apiBase, tokenEnv)
  const local = await candidates(options)
  const summary = {
    batch_id: batchId, api_base: client.origin, dry_run: !apply, importable_orders: 0, new_files: 0,
    insert_empty_stages: 0, replace_croper_stages: 0, replace_croper_rows: 0, append_pds_stages: 0,
    advanced_version_stages: 0, needs_review_version: 0,
    r2_reused_objects: 0, r2_upload_objects: 0, r2_upload_bytes: 0, duplicates: 0,
    skipped_protected_admin_stage: local.protectedStages, incomplete_stages: local.incomplete,
    needs_review_hidden_stage: 0, needs_review_existing_legacy_media: 0, needs_review_capacity: 0,
    skipped_existing_other_source: 0, other_source_stages: {}, inserted_count: 0, replaced_count: 0,
    statuses: {}, details: [],
  }
  const seen = new Set()
  for (const batch of batches(local.files)) {
    const files = new Map(batch.map(f => [f.r2_key, f]))
    const pairs = Map.groupBy(batch, f => pair(f.item))
    const plan = await client.post('plan', { batch_id: batchId, items: batch.map(f => f.item) })
    const ready = []
    for (const d of plan.details) {
      const group = pairs.get(pair(d))
      if (!group || !validStatus.has(d.status) || d.r2_keys.some(k => !group.some(f => f.r2_key === k))) invalid()
      pairs.delete(pair(d))
      summary.duplicates += count(d.duplicate_count)
      if (d.status === 'ready') {
        if (!d.plan_token || !d.r2_keys.length || !['insert_empty', 'replace_croper', 'append_pds'].includes(d.mode)) invalid()
        if (d.target_version_nos !== undefined && (!Array.isArray(d.target_version_nos) ||
          !d.target_version_nos.length || d.target_version_nos.some(v => !Number.isSafeInteger(v) || v < 1))) invalid()
        if (d.advances_version === true) summary.advanced_version_stages++
        summary[d.mode + '_stages']++
        summary.replace_croper_rows += count(d.replace_count)
        summary.new_files += d.r2_keys.length
        ready.push(d)
      }
      if (d.status === 'skipped_existing_other_source') for (const source of d.other_sources) {
        if (!/^[a-z][a-z0-9_-]{0,47}$/.test(source) || Object.hasOwn(Object.prototype, source)) invalid()
        summary.other_source_stages[source] = (summary.other_source_stages[source] ?? 0) + 1
      }
    }
    if (pairs.size) invalid()
    summary.importable_orders += new Set(ready.map(d => d.order_no)).size
    for (const o of plan.objects) {
      if (!files.has(o.r2_key) || !['missing', 'already_exists'].includes(o.status)) invalid()
      if (seen.has(o.r2_key)) continue
      seen.add(o.r2_key)
      if (o.status === 'missing') {
        summary.r2_upload_objects++
        summary.r2_upload_bytes += files.get(o.r2_key).item.byte_size
      } else summary.r2_reused_objects++
    }
    const reused = apply ? await transfer(client, ready, files, concurrency) : new Set()
    for (const d of plan.details) {
      const result = apply && d.status === 'ready'
        ? await client.post('commit', { batch_id: batchId, plan_token: d.plan_token }) : d
      const { status } = result
      if (!validStatus.has(status) || pair(result) !== pair(d)) invalid()
      const receipt = {
        order_no: d.order_no, stage: d.stage, status, mode: d.status === 'ready' ? d.mode : null,
        target_version_nos: d.status === 'ready' ? d.target_version_nos : undefined,
        advances_version: d.advances_version === true,
        inserted_count: count(result.inserted_count ?? 0), replaced_count: count(result.replaced_count ?? 0),
        reused_count: d.r2_keys.filter(key => reused.has(key)).length, r2_keys: d.r2_keys,
      }
      summary.inserted_count += receipt.inserted_count
      summary.replaced_count += receipt.replaced_count
      summary.statuses[status] = (summary.statuses[status] ?? 0) + 1
      if (typeof summary[status] === 'number') summary[status]++
      summary.details.push(receipt)
      if (apply) await appendFile(join(root, 'state/push.jsonl'), JSON.stringify({
        batch_id: batchId, api_base: client.origin, ...receipt, at: new Date().toISOString(),
      }) + '\n', { mode: 0o600, flush: true,
        flag: constants.O_WRONLY | constants.O_CREAT | constants.O_APPEND | constants.O_NOFOLLOW })
    }
  }
  if (report) await save(report, summary)
  return summary
}

export function formatPush(s) {
  return [
    s.dry_run ? '只读对账' : '静默导入', '批次 ' + s.batch_id,
    '可导入订单 ' + s.importable_orders + '，净新增文件 ' + s.new_files + '，重复跳过 ' + s.duplicates,
    '空阶段补齐 ' + s.insert_empty_stages + '，同源追加 ' + s.append_pds_stages +
      '，替换旧同步阶段 ' + s.replace_croper_stages + '，预计替换旧行 ' + s.replace_croper_rows,
    '计划升版阶段 ' + s.advanced_version_stages + '，版本复核 ' + s.needs_review_version,
    'R2 复用 ' + s.r2_reused_objects + '，待上传 ' + s.r2_upload_objects + '，上传字节 ' + s.r2_upload_bytes,
    '人工保护 ' + s.skipped_protected_admin_stage + '，隐藏复核 ' + s.needs_review_hidden_stage +
      '，非规范旧图复核 ' + s.needs_review_existing_legacy_media + '，超限复核 ' + s.needs_review_capacity,
    '断点不全 ' + s.incomplete_stages + '，其他来源跳过 ' + s.skipped_existing_other_source +
      ' ' + JSON.stringify(s.other_source_stages),
    '实际新增 ' + s.inserted_count + '，实际替换 ' + s.replaced_count + '，阶段状态 ' + JSON.stringify(s.statuses),
  ].join('\n')
}
