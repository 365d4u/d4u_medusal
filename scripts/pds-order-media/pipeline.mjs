import { join } from 'node:path'
import { classify, isProtected, orderNumber, safeName, stages } from './classifier.mjs'
import { FileFailure, processFile } from './compressor.mjs'
import { parallel, sourceUpdatedAt } from './pds-client.mjs'
import { checkpoints, load, save } from './state.mjs'

export function summary(items) {
  const counts = { include: 0, blocked: 0, archived_subdir: 0, needs_review: 0, protected_admin_stage: 0 }
  const included = Object.fromEntries(stages.map(stage => [stage, 0]))
  const samples = {}
  const details = []
  for (const row of items) {
    counts[row.decision]++
    if (row.decision === 'include') included[row.stage]++
    else if (row.decision === 'needs_review') {
      samples[row.original_name] = (samples[row.original_name] ?? 0) + 1
    } else details.push([row.order_no, row.file_id, row.original_name, row.decision, row.reason, row.stage].join(' | '))
  }
  return { counts, included, samples, details }
}

export async function scan(client, { root, year, month, tag, limitOrders, concurrency, protectedSet }) {
  async function folder(parent, name) {
    const found = (await client.listAllFiles(parent)).find(row => row.type === 'folder' && row.name === name)
    if (!found) throw new Error('Folder missing')
    return found.file_id
  }
  const monthId = await folder(await folder('root', year), month)
  const folders = (await client.listAllFiles(monthId)).filter(row => row.type === 'folder')
  const orders = folders.filter(row => orderNumber(row.name))
  const selected = orders.slice(0, limitOrders)
  const items = []
  async function walk(parent, order_no, prefix = '') {
    for (const file of await client.listAllFiles(parent)) {
      if (file.type === 'folder') {
        await walk(file.file_id, order_no, prefix + file.name + '/')
        continue
      }
      if (!/^[\w-]+$/.test(file.file_id) ||
        (file.revision_id != null && !/^[\w-]+$/.test(file.revision_id)) ||
        (file.size != null && !Number.isSafeInteger(file.size))) throw new Error('Invalid file metadata')
      const hash = file.content_hash
      items.push({
        order_no, file_id: file.file_id, revision_id: file.revision_id ?? null,
        source_updated_at: sourceUpdatedAt(file),
        pds_sha1: /^[a-f\d]{40}$/i.test(hash) ? hash.toLowerCase() : null,
        original_name: safeName(file.name), size_raw: file.size ?? null,
        ...classify(order_no, prefix + file.name, protectedSet),
      })
    }
  }
  await parallel(selected, concurrency, row => walk(row.file_id, orderNumber(row.name)))
  items.sort((a, b) => a.order_no.localeCompare(b.order_no) || a.file_id.localeCompare(b.file_id))
  const { counts, included, samples, details } = summary(items)
  const stats = { orders: selected.length, unmatched_folders: folders.length - orders.length, counts, included, samples }
  const lines = obj => Object.entries(obj).map(([k, v]) => '- ' + k + ' × ' + v)
  const report = [
    '# 订单素材扫描', '', '订单目录 ' + stats.orders + '，未匹配目录 ' + stats.unmatched_folders,
    '', '## 分类', ...lines(counts), '', '## 可同步阶段', ...lines(included),
    '', '## 待复核文件名模式（已脱敏）', ...lines(samples),
    '', '## 拦截、归档和人工保护明细', '', '订单 | 文件 ID | 脱敏名 | 判定 | 原因 | 阶段',
    '---|---|---|---|---|---', ...details, '',
  ]
  const prefix = join(root, 'reports', tag)
  await save(prefix + '-manifest.json', { ...stats, items })
  await save(prefix + '-summary.md', report.join('\n'))
  return stats
}

export async function sync(client, { root, manifest, orders, limitFiles, concurrency, protectedSet, clean }) {
  const { items } = await load(manifest)
  // Protect the entire pair even if a merged manifest also contains older include rows.
  const guarded = new Set(protectedSet)
  for (const row of items) {
    if (row.decision === 'protected_admin_stage') {
      guarded.add(row.order_no.trim().toUpperCase() + ':' + row.stage.trim().toLowerCase())
    }
  }
  const queue = new Map()
  for (const row of items) {
    if (row.decision !== 'include' || isProtected(guarded, row.order_no, row.stage)) continue
    if (orders && !orders.includes(row.order_no)) continue
    queue.set(row.file_id, row)
  }
  const state = await checkpoints(root)
  const counts = { processed: 0, skipped: 0, failed: 0 }
  await parallel([...queue.values()].slice(0, limitFiles), concurrency, async row => {
    try {
      const status = await processFile(root, row, state, client, clean)
      counts[status]++
    } catch (error) {
      // Manifest validation and state persistence failures remain fatal.
      if (!(error instanceof FileFailure)) throw error
      await state.fail(row, error)
      counts.failed++
    }
  })
  return counts
}

export async function delta(client, { root, drive, init }) {
  const path = join(root, 'state/delta-cursor.json')
  const persist = async cursor => {
    if (typeof cursor !== 'string' || !cursor) throw new Error('Missing cursor')
    await save(path, { drive, cursor })
  }
  if (init) {
    await persist((await client.getLastCursor()).cursor)
    return { initialized: true }
  }
  const saved = await load(path)
  if (saved.drive !== drive) throw new Error('Cursor drive mismatch')
  let cursor = saved.cursor
  const counts = { added: 0, overwritten: 0, deleted: 0, unknown: 0 }
  const seen = new Set()
  while (true) {
    if (seen.has(cursor)) throw new Error('Repeated cursor')
    seen.add(cursor)
    const page = await client.listDelta(cursor)
    for (const item of page.items) {
      const action = String(item.action ?? item.event_type ?? item.change_type ?? '').toLowerCase()
      if (item.deleted || item.is_deleted || /delete|remove|trash/.test(action)) counts.deleted++
      else if (/create|add/.test(action)) counts.added++
      else if (/update|overwrite|modify/.test(action)) counts.overwritten++
      else if (item.created_at && item.updated_at) {
        counts[item.created_at === item.updated_at ? 'added' : 'overwritten']++
      } else counts.unknown++
    }
    cursor = page.next_cursor ?? page.cursor
    if (!page.has_more) break
    if (!cursor) throw new Error('Missing cursor')
  }
  await persist(cursor)
  return counts
}
