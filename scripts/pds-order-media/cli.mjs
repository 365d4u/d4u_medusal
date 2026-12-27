#!/usr/bin/env node
import { resolve } from 'node:path'
import { parseArgs } from 'node:util'
import { orderNumber, protectedStages } from './classifier.mjs'
import { createClient, defaultBase } from './pds-client.mjs'
import { delta, scan, scanFinished, scanRecent, sync } from './pipeline.mjs'
import { push, formatPush } from './pusher.mjs'
import { defaultRoot, initialize, load } from './state.mjs'

const commands = {
  'scan-recent': ['since', 'days', 'time-field', 'drive-id', 'root-name', 'kind', 'tag', 'protected-stages', 'limit-orders'],
  'scan-finished': ['drive-id', 'root-name', 'year', 'month', 'limit-days', 'limit-orders', 'tag', 'protected-stages'],
  scan: ['year', 'month', 'limit-orders', 'tag', 'protected-stages'],
  sync: ['manifest', 'orders', 'limit-files', 'keep-raw', 'clean-raw', 'fail-on-error', 'protected-stages'],
  delta: ['drive-id', 'init-cursor'],
  push: ['manifest', 'api-base', 'token-env', 'orders', 'limit-orders', 'apply', 'batch-id', 'report', 'json', 'protected-stages'],
}
const flags = ['keep-raw', 'clean-raw', 'fail-on-error', 'init-cursor', 'apply', 'json']

export function parse([command, ...args]) {
  if (!Object.hasOwn(commands, command)) throw new Error('Expected scan, scan-finished, scan-recent, sync, delta or push')
  const keys = [...commands[command], 'workdir', 'base-url', 'concurrency']
  const options = Object.fromEntries(keys.map(key => [key, { type: flags.includes(key) ? 'boolean' : 'string' }]))
  const { values: v } = parseArgs({ args, options, allowPositionals: false })
  function positive(value) {
    if (value === undefined) return
    if (!/^[1-9]\d*$/.test(value) || !Number.isSafeInteger(Number(value))) throw new Error('Expected positive integer')
    return Number(value)
  }
  const { year, month, manifest } = v
  const finished = command === 'scan-finished'
  if (finished && (!/^\d{4}$/.test(year) || !month || month.split(',').some(m =>
    !/^\d{4}(0[1-9]|1[0-2])$/.test(m) || !m.startsWith(year)) ||
    (v.tag !== undefined && !/^[\w-]+$/.test(v.tag)) || v['root-name']?.trim() === '')) throw new Error('Invalid scan arguments')
  const tag = v.tag ?? (finished ? month.replaceAll(',', '-') + '-finished' : year?.slice(0, 4) + '-' + month?.split('月')[0].padStart(2, '0'))
  if (command === 'scan' && (!/^\d{4}年$/.test(year) || !/^(?:0?[1-9]|1[0-2])月[A-Z]{3}$/.test(month)
    || !/^[\w-]+$/.test(tag))) throw new Error('Invalid scan arguments')
  const orders = v.orders?.toUpperCase().split(',').map(order => order.trim())
  if (command === 'push') {
    const apiBase = v['api-base'] ?? process.env.D4U_API_BASE_URL
    const tokenEnv = v['token-env'] ?? 'D4U_API_TOKEN'
    if (!manifest || !apiBase || !/^[A-Za-z_]\w*$/.test(tokenEnv) || v.workdir === '' || v.report === '' ||
      v['protected-stages'] === '' || v['base-url'] !== undefined || orders?.some(order => orderNumber(order) !== order) ||
      (v['batch-id'] !== undefined && !/^[\w-]{1,128}$/.test(v['batch-id']))) throw new Error('Invalid push arguments')
    return { command, root: resolve(v.workdir ?? defaultRoot), manifest, orders, apiBase, tokenEnv,
      concurrency: positive(v.concurrency) ?? 4, limitOrders: positive(v['limit-orders']), apply: !!v.apply,
      batchId: v['batch-id'], report: v.report, json: !!v.json, protection: v['protected-stages'] }
  }
  if (command === 'sync' && (!manifest || (v['keep-raw'] && v['clean-raw']) ||
    orders?.some(order => orderNumber(order) !== order))) throw new Error('Invalid sync arguments')
  const drive = v['drive-id'] ?? (finished ? '1040' : '1070')
  const base = v['base-url'] ?? process.env.PDS_BASE_URL ?? defaultBase
  if (!/^\d+$/.test(drive) || new URL(base).protocol !== 'https:' || v.workdir === '' ||
    v['protected-stages'] === '') throw new Error('Invalid options')
  if (command === 'scan-recent') {
    const timeField = v['time-field'] ?? 'created_at'
    const kind = v.kind ?? (drive === '1040' ? 'finished' : 'stages')
    const recentTag = v.tag ?? 'recent-' + drive
    const days = positive(v.days) ?? 30
    if (!['created_at', 'updated_at'].includes(timeField) || !['stages', 'finished'].includes(kind) ||
      !/^[\w-]+$/.test(recentTag) || v['root-name']?.trim() === '' ||
      (v.since !== undefined && (v.days !== undefined ||
        !/^\d{4}-\d\d-\d\dT\d\d:\d\d(:\d\d(\.\d+)?)?(Z|[+-]\d\d:\d\d)$/.test(v.since))))
      throw new Error('Invalid scan arguments')
    const start = new Date(v.since ?? Date.now() - days * 86400000)
    if (!Number.isFinite(start.getTime())) throw new Error('Invalid scan arguments')
    return { command, drive, base, kind, tag: recentTag, since: start.toISOString(), timeField,
      rootName: v['root-name'], root: resolve(v.workdir ?? defaultRoot), protection: v['protected-stages'],
      concurrency: positive(v.concurrency) ?? 6, limitOrders: positive(v['limit-orders']) }
  }
  return {
    ...(finished && { rootName: v['root-name'] ?? 'B每日出货-Daily finished products', limitDays: positive(v['limit-days']) }),
    command, year, month, tag, drive, base, orders, manifest, root: resolve(v.workdir ?? defaultRoot),
    concurrency: positive(v.concurrency) ?? 4, limitFiles: positive(v['limit-files']),
    limitOrders: positive(v['limit-orders']), clean: !!v['clean-raw'], init: !!v['init-cursor'],
    failOnError: !!v['fail-on-error'], protection: v['protected-stages'],
  }
}

export async function main(args) {
  const options = parse(args)
  options.protectedSet = protectedStages(options.protection ? await load(options.protection) : [])
  if (options.command === 'push') return push(options)
  const client = createClient(options)
  await initialize(options.root)
  const result = await { scan, 'scan-finished': scanFinished, 'scan-recent': scanRecent, sync, delta }[options.command](client, options)
  if (result.failed) {
    console.error('Failed files: ' + result.failed + '. See state/failed.jsonl')
    if (options.failOnError) process.exitCode = 1
  }
  return result
}

if (import.meta.main) {
  try {
    const result = await main(process.argv.slice(2))
    console.log(process.argv[2] === 'push' && !process.argv.includes('--json') ? formatPush(result) : JSON.stringify(result))
  } catch (error) {
    const safe = new Set([
      'Expected scan, scan-finished, scan-recent, sync, delta or push', 'Expected positive integer', 'Invalid scan arguments',
      'Invalid push arguments', 'Missing IAM credential', 'Invalid processed path', 'Invalid processed file',
      'Processed file mismatch', 'Invalid import response', 'Upload failed', 'Import unavailable',
      'Invalid sync arguments', 'Invalid options', 'Invalid protected stages', 'Invalid protected stage',
      'Missing PDS_API_KEY', 'PDS retries exhausted', 'Folder missing', 'Invalid file metadata',
      'Invalid manifest item', 'SHA-1 mismatch', 'Size mismatch', 'Invalid dimensions', 'Missing cursor',
      'Cursor drive mismatch', 'Repeated cursor', 'Repeated marker', 'ffmpeg failed', 'ffprobe failed', 'cwebp failed',
    ])
    const status = safe.has(error.message) || /^(?:PDS|Import|Upload) HTTP \d{3}$/.test(error.message)
      ? error.message : 'Check arguments, credentials, inputs and disk'
    console.error('PDS pipeline failed. ' + status)
    process.exitCode = 1
  }
}
