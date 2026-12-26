import { join } from 'node:path'
import { classify, isProtected, orderNumber, safeName, skipFinishedFolder, stages } from './classifier.mjs'
import { FileFailure, processFile } from './compressor.mjs'
import { parallel, sourceTime, sourceUpdatedAt } from './pds-client.mjs'
import { checkpoints, load, save, withDrive } from './state.mjs'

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

async function folder(client, parent, name) {
  const found = (await client.listAllFiles(parent)).find(row => row.type === 'folder' && row.name === name)
  if (!found) throw new Error('Folder missing')
  return found.file_id
}

async function walk(client, parent, visit, skipFolder, prefix = '') {
  for (const file of await client.listAllFiles(parent)) {
    if (file.type === 'folder') {
      if (!skipFolder?.(file.name)) await walk(client, file.file_id, visit, skipFolder, prefix + file.name + '/')
    } else visit(file, prefix + file.name)
  }
}

function metadata(file) {
  if (!/^[\w-]+$/.test(file.file_id) ||
    (file.revision_id != null && !/^[\w-]+$/.test(file.revision_id)) ||
    (file.size != null && !Number.isSafeInteger(file.size))) throw new Error('Invalid file metadata')
  const hash = file.content_hash
  return {
    file_id: file.file_id, revision_id: file.revision_id ?? null,
    source_created_at: sourceTime(file.created_at),
    source_updated_at: sourceUpdatedAt(file),
    pds_sha1: /^[a-f\d]{40}$/i.test(hash) ? hash.toLowerCase() : null,
    original_name: safeName(file.name), size_raw: file.size ?? null,
  }
}

async function stageItems(client, selected, concurrency, protectedSet) {
  const items = []
  await parallel(selected, concurrency, ({ id, order_no }) => {
    return walk(client, id, (file, path) => {
      items.push({ order_no, ...metadata(file), ...classify(order_no, path, protectedSet) })
    })
  })
  items.sort((a, b) => a.order_no.localeCompare(b.order_no) || a.file_id.localeCompare(b.file_id))
  return items
}

async function finishedItems(client, selected, concurrency, protectedSet, drive) {
  const unique = new Map()
  const priority = { include: 0, needs_review: 1, protected_admin_stage: 2 }
  await parallel(selected, concurrency, ({ id, order_no, ship_date_folder, rework }) =>
    walk(client, id, (file, path) => {
      if (!/\.(?:jpe?g|png|webp|heic|mp4|mov)$/i.test(file.name)) return
      const classification = classify(order_no, path)
      if (['blocked', 'archived_subdir'].includes(classification.decision)) return
      const [decision, reason] = isProtected(protectedSet, order_no, 'finished')
        ? ['protected_admin_stage', 'website_admin']
        : rework ? ['needs_review', 'rework_folder_review'] : ['include', 'finished']
      // Prefer the safest decision, then a stable date regardless of worker completion order.
      const prev = unique.get(file.file_id)
      if (prev && (priority[prev.decision] > priority[decision] ||
        (prev.decision === decision && prev.ship_date_folder <= ship_date_folder))) return
      unique.set(file.file_id, { order_no, ...metadata(file), drive_id: drive, ship_date_folder,
        stage: 'finished', decision, reason, version_hint: null })
    }, skipFinishedFolder))
  return [...unique.values()].sort((a, b) => a.order_no.localeCompare(b.order_no) ||
    (a.ship_date_folder ?? '').localeCompare(b.ship_date_folder ?? '') || a.file_id.localeCompare(b.file_id))
}

function orderMonths(orders) {
  const order_months = {}
  for (const order of orders) {
    const group = order.replace(/\d+$/, '')
    order_months[group] = (order_months[group] ?? 0) + 1
  }
  return order_months
}

function cdOrder(name) {
  return name.match(/^CD\d{2,4}[A-Z]{3}\d{3,6}(?!\d)/i)?.[0].toUpperCase()
}

function orderFolder(id, name, order_no, ship_date_folder) {
  return { id, order_no, ship_date_folder, rework: /返|重做|补发|rework/i.test(name.slice(order_no.length)) }
}

export async function scan(client, { root, year, month, tag, limitOrders, concurrency, protectedSet }) {
  const monthId = await folder(client, await folder(client, 'root', year), month)
  const folders = (await client.listAllFiles(monthId)).filter(row => row.type === 'folder')
  const orders = folders.filter(row => orderNumber(row.name))
  const selected = orders.slice(0, limitOrders)
  const items = await stageItems(client, selected.map(row => ({
    id: row.file_id, order_no: orderNumber(row.name),
  })), concurrency, protectedSet)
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

export async function scanFinished(client, { root, year, month, tag, drive = '1040',
  rootName = 'B每日出货-Daily finished products', limitDays, limitOrders, concurrency = 4, protectedSet }) {
  const yearId = await folder(client, await folder(client, 'root', rootName), year)
  const days = []
  for (const name of new Set(month.split(','))) {
    const id = await folder(client, yearId, name)
    // Batch labels can contain typos, including a different year.
    days.push(...(await client.listAllFiles(id)).filter(row => row.type === 'folder'))
  }
  const orders = new Set(), selected = []
  let unmatched_folders = 0
  for (const day of days.slice(0, limitDays)) {
    for (const row of await client.listAllFiles(day.file_id)) {
      if (row.type !== 'folder') continue
      const order_no = cdOrder(row.name)
      if (!order_no) { unmatched_folders++; continue }
      if (!orders.has(order_no) && orders.size >= limitOrders) continue
      orders.add(order_no)
      selected.push(orderFolder(row.file_id, row.name, order_no, day.name))
    }
  }

  const items = await finishedItems(client, selected, concurrency, protectedSet, drive)
  const { counts, included } = summary(items)
  const order_months = orderMonths(orders), totals = new Map()
  for (const row of items) if (row.decision === 'include')
    totals.set(row.order_no, (totals.get(row.order_no) ?? 0) + 1)
  const over_limit_orders = [...totals.values()].filter(n => n > 15).length
  const stats = { kind: 'finished', drive_id: drive, orders: orders.size, unmatched_folders,
    order_months, counts, included, over_limit_orders }
  const lines = obj => Object.entries(obj).map(([key, n]) => '- ' + key + ' × ' + n)
  const report = ['# 成品素材扫描', '', '订单 ' + orders.size + '，未匹配目录 ' + unmatched_folders,
    '可同步文件超过 15 个的订单数 ' + over_limit_orders, '', '## 订单月份（去重订单数）',
    ...lines(order_months), '', '## 分类（文件数）', ...lines(counts), '']
  const prefix = join(root, 'reports', tag)
  await save(prefix + '-manifest.json', { ...stats, items })
  await save(prefix + '-summary.md', report.join('\n'))
  return stats
}

export async function scanRecent(client, { root, tag, drive, kind, since, timeField, rootName,
  concurrency = 6, limitOrders, protectedSet }) {
  const cache = new Map()
  async function locate(file) {
    const chain = [], seen = new Set()
    let id = file.parent_file_id
    while (id !== 'root') {
      if (!id || seen.has(id)) throw new Error('Invalid file metadata')
      seen.add(id)
      // Cache in-flight requests too, since siblings can be on the same page.
      if (!cache.has(id)) cache.set(id, client.getFile(id))
      const parent = await cache.get(id)
      chain.push({ id, name: parent.name })
      id = parent.parent_file_id
    }
    chain.reverse()
    const start = rootName ? chain.findIndex(row => row.name === rootName) + 1 : 0
    if (rootName && !start) return
    for (let i = start; i < chain.length; i++) {
      const row = chain[i], order = cdOrder(row.name)
      if (!order) continue
      const day = chain[i - 1]?.name
      return orderFolder(row.id, row.name, order, /^\d{8}$/.test(day) ? day : null)
    }
  }

  // PDS search accepts UTC seconds without fractional seconds or a timezone suffix.
  const searchSince = new Date(since).toISOString().slice(0, 19)
  const query = 'type = "file" and (category = "image" or category = "video") and ' +
    timeField + ' >= "' + searchSince + '"'
  const active = new Map(), markers = new Set(), hits = new Set()
  let marker = ''
  do {
    if (markers.has(marker)) throw new Error('Repeated marker')
    markers.add(marker)
    const page = await client.searchFiles(query, marker, timeField + ' DESC')
    const located = []
    await parallel([...page.items.entries()], concurrency, async ([i, file]) => {
      located[i] = await locate(file)
    })
    // Keep search order for --limit-orders, but collect later hits for every selected order.
    for (const [i, file] of page.items.entries()) {
      const row = located[i]
      if (!row || hits.has(file.file_id)) continue
      hits.add(file.file_id)
      if (!active.has(row.order_no)) active.set(row.order_no, {
        order_no: row.order_no, latest_created_at: null, recent_hit_count: 0, folders: new Map(),
      })
      const entry = active.get(row.order_no)
      entry.folders.set(row.id, row)
      entry.recent_hit_count++
      const created = sourceTime(file.created_at)
      if (created && (!entry.latest_created_at || entry.latest_created_at < created)) entry.latest_created_at = created
    }
    marker = page.next_marker
  } while (marker)

  // Never publish search hits as a gallery. Expand each discovered directory without a time filter.
  const selected = [...active.values()].slice(0, limitOrders)
  const folders = selected.flatMap(entry => [...entry.folders.values()])
  const items = kind === 'finished'
    ? await finishedItems(client, folders, concurrency, protectedSet, drive)
    : await stageItems(client, folders, concurrency, protectedSet)
  for (const item of items) item.drive_id = drive
  const { counts, included } = summary(items)
  const order_months = orderMonths(selected.map(entry => entry.order_no))
  const stats = { kind, drive_id: drive, since, time_field: timeField, active_orders: active.size,
    orders: selected.length, order_months, counts, included }
  const activity = selected.map(({ folders, ...entry }) => ({ ...entry, order_folder_ids: [...folders.keys()] }))
  const lines = obj => Object.entries(obj).map(([key, n]) => '- ' + key + ' × ' + n)
  const report = ['# 近期活跃订单', '', '活跃订单总数 ' + active.size + '，本次扫描 ' + selected.length,
    '', '## 订单月份', ...lines(order_months), '', '## 可同步阶段', ...lines(included),
    '', '## 分类', ...lines(counts), '']
  const prefix = join(root, 'reports', tag)
  await save(prefix + '-manifest.json', { ...stats, activity, items })
  await save(prefix + '-summary.md', report.join('\n'))
  return stats
}

export async function sync(client, { root, manifest, orders, limitFiles, concurrency, protectedSet, clean }) {
  const { items, drive_id } = await load(manifest)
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
    const item = withDrive(row, drive_id)
    queue.set(item.drive_id + ':' + item.file_id, item)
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
