#!/usr/bin/env node
/**
 * Build a private read-only plan for verified legacy media on existing Medusa rows.
 * Later application and rollback use exact row/column content guards.
 */
'use strict'

const assert = require('node:assert/strict')
const { createHash } = require('node:crypto')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { parseArgs } = require('node:util')
const root = path.resolve(__dirname, '..')
const { Parser } = require(path.join(root, 'apps/storefront/node_modules/htmlparser2'))
const { decodeHTMLAttribute } = require(path.join(root, 'apps/storefront/node_modules/entities'))

const LEGACY = 'https://img.365d4u.com'
const DESTINATION = 'https://img.3654u.top'
const MEDIA_EXTENSION = /\.(?:avif|bmp|gif|heic|heif|ico|jfif|jpe?g|jpe|jxl|mpo|png|svg|tiff?|webp|m4v|mov|mp4|ogv|webm|m3u8)$/i
const ENVIRONMENTS = { test: 'testmedusa.365d4u.com', production: 'medusa.365d4u.com' }
const HEX = /^[a-f0-9]{64}$/
const CONTENT = ['homepage_settings', 'category_tree_all', 'live_sale_products', 'waterfall_ads',
  'global_policies', 'reviews', 'product-reviews']
const MEDIA_ATTRS = {
  img: new Set(['src', 'data-src', 'srcset', 'data-srcset']),
  video: new Set(['src', 'poster', 'data-src']),
  source: new Set(['src', 'srcset', 'data-src']),
  a: new Set(['href']),
}
const MEDIA_KEYS = ['image', 'thumbnail', 'video', 'poster', 'image_url', 'video_url', 'poster_url',
  'thumbnail_url', 'desktop_image', 'mobile_image', 'pc_image_url', 'mobile_image_url',
  'pc_video_url', 'mobile_video_url']
const SHA = value => createHash('sha256').update(value).digest('hex')

class MediaMigrationError extends Error {}

function verify(ok, reason) {
  if (!ok) throw new MediaMigrationError(reason)
}

function nativeKey(url, origin) {
  if (typeof url !== 'string' || !url.startsWith(origin + '/') || /[\u0000-\u001f\u007f\\?#]/.test(url)) {
    return null
  }
  const parts = url.slice(origin.length + 1).split('/')
  try {
    const decoded = parts.map(part => decodeURIComponent(part))
    if (decoded.some(part => !part || part === '.' || part === '..' || /[\/\\%?#\u0000-\u001f\u007f]/.test(part))) {
      return null
    }
    return decoded.join('/')
  } catch {
    return null
  }
}

function mapFromBytes(input) {
  const parsed = JSON.parse(input.toString('utf8').replace(/^\uFEFF/, ''))
  verify(parsed.version === 1 && Array.isArray(parsed.mappings) && parsed.mappings.length > 0,
    'Expected the version 1 SHA-backed URL map')
  const exact = new Map()
  const canonical = new Map()
  const destinations = new Map()
  for (const row of parsed.mappings) {
    const source = nativeKey(row.source_url, LEGACY)
    const target = nativeKey(row.r2_url, DESTINATION)
    const encodedTarget = target && target.split('/').map(part =>
      encodeURIComponent(part).replace(/[!'()*]/g, character => '%' + character.charCodeAt(0).toString(16).toUpperCase())).join('/')
    verify(source && target && MEDIA_EXTENSION.test(source) && MEDIA_EXTENSION.test(target) && HEX.test(row.sha256)
      && row.r2_url === DESTINATION + '/' + encodedTarget, 'The URL map includes an unsafe URL or invalid SHA-256')
    verify(!exact.has(row.source_url), 'The URL map repeats an exact source URL')
    const prior = canonical.get(source)
    verify(!prior || (prior.r2_url === row.r2_url && prior.sha256 === row.sha256),
      'Equivalent source URL spellings have conflicting destinations')
    verify(!destinations.has(target) || destinations.get(target) === row.sha256,
      'One destination key has two content hashes')
    exact.set(row.source_url, row)
    canonical.set(source, row)
    destinations.set(target, row.sha256)
  }
  return { exact, canonical, sha256: SHA(input) }
}

function referenceEdit(raw, begin, mappings, audit, label) {
  const decoded = decodeHTMLAttribute(raw)
  if (!decoded.startsWith(LEGACY + '/')) return null
  const clean = decoded.split(/[?#]/, 1)[0]
  if (!MEDIA_EXTENSION.test(clean) && !MEDIA_EXTENSION.test(nativeKey(clean, LEGACY) || '')) return null
  let reason
  if (/[?#]/.test(decoded)) reason = 'legacy_query_or_fragment'
  else if (!nativeKey(decoded, LEGACY)) reason = 'unsafe_legacy_path'
  else {
    const choice = mappings.exact.get(decoded) || mappings.canonical.get(nativeKey(decoded, LEGACY))
    if (choice) return { offset: begin, before: raw, after: choice.r2_url }
    reason = 'no_verified_mapping'
  }
  audit(label, reason, SHA(decoded))
  return null
}

function srcsetTokens(value) {
  const tokens = []
  let cursor = 0
  while (cursor < value.length) {
    while (cursor < value.length && /[,\t\n\f\r ]/.test(value[cursor])) cursor++
    const start = cursor
    while (cursor < value.length && !/[\t\n\f\r ]/.test(value[cursor])) cursor++
    const candidate = value.slice(start, cursor)
    if (!candidate) break
    const url = candidate.replace(/,+$/, '')
    if (url) tokens.push([start, url])
    if (url.length !== candidate.length) continue
    let parentheses = 0
    while (cursor < value.length) {
      const character = value[cursor++]
      if (character === '(') parentheses++
      if (character === ')') parentheses = Math.max(0, parentheses - 1)
      if (character === ',' && !parentheses) break
    }
  }
  return tokens
}

function stringEdits(value, format, mappings, audit, label) {
  if (typeof value !== 'string' || !value.includes(LEGACY + '/')) return []
  const found = []
  function consider(raw, offset) {
    const edit = referenceEdit(raw, offset, mappings, audit, label)
    if (edit) found.push(edit)
  }
  if (format === 'url' || (format === 'url-or-html' && !value.includes('<'))) {
    const trimmed = value.trim()
    if (trimmed) consider(trimmed, value.indexOf(trimmed))
    return found
  }
  const parser = new Parser({
    onopentag(name, attributes) {
      const allowed = MEDIA_ATTRS[name]
      if (!allowed) return
      const start = parser.startIndex
      const opening = value.slice(start, parser.endIndex + 1)
      const attrs = /\s+([^\s=<>/'"]+)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<> \x60]+))/dg
      const matches = [...opening.matchAll(attrs)]
      for (const match of matches) {
        const key = match[1].toLowerCase()
        if (!allowed.has(key) || !Object.hasOwn(attributes, key)
            || matches.filter(item => item[1].toLowerCase() === key).length !== 1) continue
        const group = match[2] !== undefined ? 2 : match[3] !== undefined ? 3 : 4
        const raw = match[group]
        const offset = start + match.indices[group][0]
        if (key.endsWith('srcset')) {
          for (const [index, token] of srcsetTokens(raw)) consider(token, offset + index)
        } else {
          const trimmed = raw.trim()
          if (trimmed) consider(trimmed, offset + raw.indexOf(trimmed))
        }
      }
    },
  }, { decodeEntities: false })
  parser.end(value)
  return found.sort((left, right) => left.offset - right.offset)
}

function patchString(value, edits, reverse = false) {
  verify(typeof value === 'string' && Array.isArray(edits) && edits.length > 0, 'Expected string edits')
  let cursor = 0
  let displacement = 0
  const output = []
  for (const edit of edits) {
    const from = reverse ? edit.after : edit.before
    const into = reverse ? edit.before : edit.after
    const offset = edit.offset + (reverse ? displacement : 0)
    verify(Number.isSafeInteger(offset) && offset >= cursor && value.slice(offset, offset + from.length) === from,
      'Stored media token no longer matches the plan')
    output.push(value.slice(cursor, offset), into)
    cursor = offset + from.length
    displacement += edit.after.length - edit.before.length
  }
  output.push(value.slice(cursor))
  return output.join('')
}

function locate(value, keys) {
  return keys.reduce((item, key) => item != null && Object.hasOwn(item, key) ? item[key] : undefined, value)
}

function fields(value, type, contentKey) {
  const output = new Map()
  function add(keys, format = 'url') {
    if (typeof locate(value, keys) === 'string') output.set(JSON.stringify(keys), { keys, format })
  }
  function list(keys, visit) {
    const items = locate(value, keys)
    if (Array.isArray(items)) items.forEach((_, index) => visit([...keys, String(index)]))
  }
  function standardMedia(keys) {
    MEDIA_KEYS.forEach(key => add([...keys, key]))
  }
  function itemMedia(keys) {
    add(keys, 'url-or-html')
    standardMedia(keys)
    for (const key of ['url', 'file_url', 'media_url', 'src']) add([...keys, key])
  }
  function category(keys) {
    standardMedia(keys)
    add([...keys, 'description'], 'html')
    list([...keys, 'children'], category)
  }
  function product(keys) {
    standardMedia(keys)
    for (const field of ['description', 'short_description', 'specifications']) add([...keys, field], 'html')
    list([...keys, 'gallery_images'], itemMedia)
    list([...keys, 'variants'], standardMedia)
    list([...keys, 'categories'], category)
  }
  function policy(keys) {
    add(keys, 'html')
    standardMedia(keys)
    for (const key of ['description', 'content', 'process', 'refund', 'shipping', 'question', 'answer', 'html']) {
      add([...keys, key], 'html')
    }
    list([...keys, 'items'], policy)
    list([...keys, 'faqs'], policy)
  }

  if (type === 'url' || type === 'html') add([], type)
  if (type === 'product-meta') {
    product(['legacy'])
    add(['description_migration', 'html'], 'html')
  }
  if (type === 'variant-meta') {
    standardMedia([])
    standardMedia(['catalog_pricing'])
  }
  if (type === 'category-meta') standardMedia([])
  if (type === 'content') {
    if (contentKey === 'homepage_settings') {
      const base = ['data']
      for (const name of ['slides', 'collections', 'categories', 'videos', 'top_ads']) list([...base, name], itemMedia)
      itemMedia([...base, 'live_ad'])
    }
    if (contentKey === 'category_tree_all') list([], category)
    if (contentKey === 'live_sale_products') {
      list(['products'], product)
      list(['live_sale', 'banners'], itemMedia)
      add(['live_sale', 'description'], 'html')
    }
    if (contentKey === 'waterfall_ads') {
      for (const group of ['carousel_ads', 'waterfall_ads']) list(['data', 'modules', group], itemMedia)
    }
    if (contentKey === 'global_policies') {
      for (const key of ['faqs', 'process_details', 'process_details_for_flash_sale', 'process_details_for_full_custom',
        'process_details_for_semi_deposit', 'ready_to_ship', 'refund_returns', 'shipping_policy', 'specifications']) {
        policy([key])
      }
    }
    if (contentKey === 'reviews' || contentKey === 'product-reviews') {
      list(Array.isArray(value) ? [] : ['reviews'], keys => list([...keys, 'media'], itemMedia))
    }
  }
  return [...output.values()]
}

const IMPORTED = "p.metadata->>'source' = 'wordpress' AND p.metadata ? 'legacy_id'"
const TABLES = {
  product: { table: 'product', where: IMPORTED.replace(/\bp\./g, 't.'), columns: { thumbnail: 'url', description: 'html', metadata: 'product-meta' } },
  image: { table: 'image', where: 'EXISTS (SELECT 1 FROM product p WHERE p.id=t.product_id AND p.deleted_at IS NULL AND ' + IMPORTED + ')',
    columns: { url: 'url' } },
  product_variant: { table: 'product_variant', where: 'EXISTS (SELECT 1 FROM product p WHERE p.id=t.product_id AND p.deleted_at IS NULL AND ' + IMPORTED + ')',
    columns: { thumbnail: 'url', metadata: 'variant-meta' } },
  product_category: { table: 'product_category', where: "t.metadata ? 'legacy_id'",
    columns: { description: 'html', metadata: 'category-meta' } },
  content: { table: 'd4u_content_record', where: 't.key = ANY(ARRAY[' + CONTENT.map(key => "'" + key + "'").join(',') + '])',
    columns: { payload: 'content' } },
}
const isJson = type => type !== 'url' && type !== 'html'

function planColumn(group, row, column, type, mappings, audit) {
  const raw = row[column]
  if (typeof raw !== 'string') return null
  const value = isJson(type) ? JSON.parse(raw) : raw
  const scope = group === 'content' ? 'content.' + row.key : group + '.' + column
  const changes = fields(value, type, row.key).flatMap(({ keys, format }) => {
    const previous = locate(value, keys)
    const edits = stringEdits(previous, format, mappings, audit, scope)
    if (!edits.length) return []
    return [{ keys, format, before_sha256: SHA(previous), after_sha256: SHA(patchString(previous, edits)), edits }]
  })
  if (!changes.length) return null
  return { group, id: row.id, column, content_key: row.key || null, before_column_sha256: SHA(raw), changes }
}

function verifyEnvironment(name, env) {
  verify(Object.hasOwn(ENVIRONMENTS, name), 'Choose --environment test or production')
  for (const variable of ['STOREFRONT_URL', 'PUBLIC_BACKEND_URL']) {
    verify(env[variable] && new URL(env[variable]).origin === 'https://' + ENVIRONMENTS[name],
      'Loaded application environment does not match --environment')
  }
  verify(env.DATABASE_URL, 'DATABASE_URL is required from the chosen Medusa backend environment')
}

async function databaseIdentity(client, name) {
  const { rows } = await client.query(
    'SELECT current_database() AS db, inet_server_addr()::text AS address, inet_server_port() AS port')
  return SHA(JSON.stringify({ environment: name, runner: os.hostname(), ...rows[0] }))
}

function tableAndType(entry) {
  verify(Object.hasOwn(TABLES, entry.group), 'Unknown plan table')
  const spec = TABLES[entry.group]
  verify(Object.hasOwn(spec.columns, entry.column), 'Unknown plan column')
  const type = spec.columns[entry.column]
  verify(typeof entry.id === 'string' && entry.id.length > 0 && HEX.test(entry.before_column_sha256),
    'Invalid plan row identity')
  return { spec, type }
}

async function readPlan(client, mappings, environment, identity) {
  const entries = []
  const unmatched = new Map()
  const inspected = {}
  const audit = (surface, reason, fingerprint) => {
    const key = JSON.stringify([surface, reason, fingerprint])
    unmatched.set(key, (unmatched.get(key) || 0) + 1)
  }
  for (const [group, spec] of Object.entries(TABLES)) {
    const columns = Object.keys(spec.columns).map(column => 't.' + column + '::text AS ' + column)
    const key = group === 'content' ? ', t.key' : ''
    const query = 'SELECT t.id' + key + ', ' + columns.join(', ') + ' FROM ' + spec.table +
      ' t WHERE t.deleted_at IS NULL AND ' + spec.where + ' ORDER BY t.id'
    const { rows } = await client.query(query)
    inspected[group] = rows.length
    for (const row of rows) {
      for (const [column, type] of Object.entries(spec.columns)) {
        const entry = planColumn(group, row, column, type, mappings, audit)
        if (entry) entries.push(entry)
      }
    }
  }
  const misses = [...unmatched.entries()].map(([key, occurrences]) => {
    const [surface, reason, source_url_sha256] = JSON.parse(key)
    return { surface, reason, source_url_sha256, occurrences }
  })
  return { version: 1, created_at: new Date().toISOString(), environment, database_identity: identity,
    map_sha256: mappings.sha256, inspected, entries, unmatched: misses }
}

function summarize(plan) {
  const columns = {}
  const misses = {}
  let urlEdits = 0
  for (const entry of plan.entries) {
    const group = entry.content_key ? 'content.' + entry.content_key : entry.group + '.' + entry.column
    columns[group] = (columns[group] || 0) + 1
    urlEdits += entry.changes.reduce((total, change) => total + change.edits.length, 0)
  }
  for (const row of plan.unmatched) misses[row.reason] = (misses[row.reason] || 0) + row.occurrences
  return { environment: plan.environment, inspected: plan.inspected, changed_columns: columns, url_edits: urlEdits,
    unmatched_unique_scope_hashes: plan.unmatched.length, unmatched_occurrences: misses }
}

function saveNew(file, data) {
  const body = Buffer.from(JSON.stringify(data, null, 2) + '\n')
  const descriptor = fs.openSync(file, 'wx', 0o600)
  try {
    fs.writeFileSync(descriptor, body)
    fs.fsyncSync(descriptor)
  } finally {
    fs.closeSync(descriptor)
  }
  return SHA(body)
}

function rowStatement(entry, lock = false) {
  const { spec } = tableAndType(entry)
  const contentKey = entry.group === 'content' ? ', t.key' : ''
  return 'SELECT t.' + entry.column + '::text AS value' + contentKey + ' FROM ' + spec.table +
    ' t WHERE t.id=$1 AND t.deleted_at IS NULL AND ' + spec.where + (lock ? ' FOR UPDATE OF t' : '')
}

function patchedChanges(raw, entry, type, reverse) {
  const value = isJson(type) ? JSON.parse(raw) : raw
  const paths = new Set()
  return entry.changes.map(change => {
    const pathKey = JSON.stringify(change.keys)
    verify(Array.isArray(change.keys) && change.keys.every(part => typeof part === 'string') && !paths.has(pathKey),
      'Invalid or duplicate media field path')
    paths.add(pathKey)
    const previous = locate(value, change.keys)
    verify(typeof previous === 'string' && SHA(previous) === (reverse ? change.after_sha256 : change.before_sha256),
      'Media field values changed after planning')
    const next = patchString(previous, change.edits, reverse)
    verify(SHA(next) === (reverse ? change.before_sha256 : change.after_sha256), 'Media field result hash differs')
    return { keys: change.keys, value: next }
  })
}

async function updatePatch(client, entry, type, previous, changes) {
  const { spec } = tableAndType(entry)
  const column = entry.column
  let current = previous
  for (let offset = 0; offset < changes.length; offset += 24) {
    const batch = changes.slice(offset, offset + 24)
    const parameters = [entry.id, current]
    let value = 't.' + column
    if (isJson(type)) {
      for (const change of batch) {
        verify(change.keys.length > 0, 'JSON patch cannot replace the entire column')
        parameters.push(change.keys, change.value)
        value = 'jsonb_set(' + value + ', $' + (parameters.length - 1) + '::text[], to_jsonb($' +
          parameters.length + '::text), false)'
      }
    } else {
      verify(batch.length === 1 && batch[0].keys.length === 0, 'Unexpected scalar patch shape')
      parameters.push(batch[0].value)
      value = '$3::text'
    }
    const sql = 'UPDATE ' + spec.table + ' t SET ' + column + '=' + value +
      ', updated_at=clock_timestamp() WHERE t.id=$1 AND t.deleted_at IS NULL AND ' + spec.where +
      ' AND t.' + column + '::text=$2 RETURNING t.' + column + '::text AS value'
    const result = await client.query(sql, parameters)
    verify(result.rowCount === 1, 'Concurrent change prevented the planned update')
    current = result.rows[0].value
  }
  const parsed = isJson(type) ? JSON.parse(current) : current
  verify(changes.every(change => locate(parsed, change.keys) === change.value), 'Database readback differs from the media patch')
  return SHA(current)
}

const entryKey = entry => JSON.stringify([entry.group, entry.id, entry.column])
const noAudit = () => {}

async function applyOrReverse(client, plan, mappings, reverse, receipt) {
  const results = []
  const recorded = new Map((receipt?.results || []).map(row => [row.column_identity, row.after_column_sha256]))
  const selected = new Set()
  if (reverse) verify(recorded.size === plan.entries.length, 'Rollback receipt does not match the plan')
  for (const entry of plan.entries) {
    const columnIdentity = SHA(entryKey(entry))
    verify(!selected.has(columnIdentity), 'Duplicate plan column')
    selected.add(columnIdentity)
    const { type } = tableAndType(entry)
    const { rows } = await client.query(rowStatement(entry, true), [entry.id])
    const old = rows[0]
    verify(rows.length === 1 && (old.key || null) === entry.content_key && typeof old.value === 'string',
      'Planned row is no longer within the migration scope')
    const expected = reverse ? recorded.get(columnIdentity) : entry.before_column_sha256
    verify(HEX.test(expected || '') && SHA(old.value) === expected, 'Planned row changed since approval')
    if (!reverse) {
      const current = planColumn(entry.group, { id: entry.id, key: old.key, [entry.column]: old.value }, entry.column,
        type, mappings, noAudit)
      verify(current && JSON.stringify(current.changes) === JSON.stringify(entry.changes), 'Plan differs from current approved media edits')
    }
    const changes = patchedChanges(old.value, entry, type, reverse)
    const updated = await updatePatch(client, entry, type, old.value, changes)
    if (reverse) verify(updated === entry.before_column_sha256, 'Rollback did not restore the original column')
    results.push({ column_identity: columnIdentity, after_column_sha256: updated })
  }
  return results
}

const HELP = [
  'Dry run by default. Load only the chosen Medusa backend environment.',
  'node --env-file=apps/backend/.env scripts/migrate-existing-media.cjs',
  '  --environment test|production --map PRIVATE_MAP.json --plan NEW_PRIVATE_PLAN.json',
  'To apply an approved plan, add --apply --confirm-plan PLAN_SHA256 --receipt NEW_PRIVATE_RECEIPT.json.',
  'To reverse a committed plan, use --rollback --confirm-plan PLAN_SHA256 --receipt PRIVATE_RECEIPT.json.',
  'Apply and rollback reject changed rows and stop atomically. Keep the files private.',
].join('\n')

async function main() {
  const { values } = parseArgs({ options: { environment: { type: 'string' }, map: { type: 'string' },
    plan: { type: 'string' }, receipt: { type: 'string' }, 'confirm-plan': { type: 'string' },
    apply: { type: 'boolean' }, rollback: { type: 'boolean' }, help: { type: 'boolean' } } })
  if (values.help) {
    console.log(HELP)
    return
  }
  const { apply, rollback, environment } = values
  verify(!apply || !rollback, 'Choose either apply or rollback')
  verify(values.map && values.plan, '--map and --plan are required')
  verifyEnvironment(environment, process.env)
  const mappings = mapFromBytes(fs.readFileSync(values.map))
  const writeMode = apply || rollback
  let plan, planHash, receipt
  if (writeMode) {
    verify(values.receipt && HEX.test(values['confirm-plan'] || ''), 'The reviewed plan SHA-256 and a private receipt path are required')
    const planBody = fs.readFileSync(values.plan)
    planHash = SHA(planBody)
    verify(planHash === values['confirm-plan'], 'Plan SHA-256 differs from operator approval')
    plan = JSON.parse(planBody)
    verify(plan.version === 1 && plan.environment === environment && plan.map_sha256 === mappings.sha256
      && Array.isArray(plan.entries) && plan.entries.length > 0, 'Plan environment or approved map differs')
    if (rollback) {
      receipt = JSON.parse(fs.readFileSync(values.receipt, 'utf8'))
      verify(receipt.version === 1 && receipt.plan_sha256 === planHash && receipt.database_identity === plan.database_identity,
        'Rollback receipt does not match the approved plan')
    } else verify(!fs.existsSync(values.receipt), 'Choose a fresh private apply receipt path')
  }

  const { Client } = require(path.join(root, 'apps/backend/node_modules/pg'))
  const client = new Client({ connectionString: process.env.DATABASE_URL, application_name: 'd4u-media-url-migration' })
  await client.connect()
  try {
    await client.query(writeMode ? 'BEGIN' : 'BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY')
    await client.query("SET LOCAL lock_timeout='3s'")
    await client.query("SET LOCAL statement_timeout='30s'")
    const identity = await databaseIdentity(client, environment)
    if (!writeMode) {
      const mode = (await client.query('SHOW transaction_read_only')).rows[0].transaction_read_only
      verify(mode === 'on', 'Expected a read-only database session')
      const result = await readPlan(client, mappings, environment, identity)
      await client.query('ROLLBACK')
      const saved = saveNew(values.plan, result)
      console.log(JSON.stringify({ operation: 'dry-run', plan_sha256: saved, ...summarize(result) }))
      return
    }
    verify(identity === plan.database_identity, 'Connected database differs from the reviewed plan')
    const results = await applyOrReverse(client, plan, mappings, Boolean(rollback), receipt)
    if (apply) saveNew(values.receipt, { version: 1, plan_sha256: planHash, database_identity: identity, results })
    await client.query('COMMIT')
    console.log(JSON.stringify({ operation: rollback ? 'rollback' : 'apply', environment, updated_columns: results.length }))
  } catch (error) {
    await client.query('ROLLBACK')
    throw error
  } finally {
    await client.end()
  }
}

module.exports = { fields, mapFromBytes, nativeKey, patchString, planColumn, patchedChanges, referenceEdit,
  stringEdits, summarize, verifyEnvironment, readPlan, applyOrReverse, databaseIdentity }

if (require.main === module) main().catch(error => {
  const reason = error instanceof MediaMigrationError ? error.message : error.name + ' ' + (error.code || '')
  console.error('Media migration stopped: ' + reason)
  process.exitCode = 1
})
