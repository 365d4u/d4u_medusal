#!/usr/bin/env node
import { resolve } from 'node:path'
import { parseArgs } from 'node:util'
import { orderNumber, protectedStages } from './classifier.mjs'
import { createClient, defaultBase } from './pds-client.mjs'
import { delta, scan, sync } from './pipeline.mjs'
import { defaultRoot, initialize, load } from './state.mjs'

const commands = {
  scan: ['year', 'month', 'limit-orders', 'tag', 'protected-stages'],
  sync: ['manifest', 'orders', 'limit-files', 'keep-raw', 'clean-raw', 'fail-on-error', 'protected-stages'],
  delta: ['drive-id', 'init-cursor'],
}
const flags = ['keep-raw', 'clean-raw', 'fail-on-error', 'init-cursor']

export function parse([command, ...args]) {
  if (!Object.hasOwn(commands, command)) throw new Error('Expected scan, sync or delta')
  const keys = [...commands[command], 'workdir', 'base-url', 'concurrency']
  const options = Object.fromEntries(keys.map(key => [key, { type: flags.includes(key) ? 'boolean' : 'string' }]))
  const { values: v } = parseArgs({ args, options, allowPositionals: false })
  function positive(value) {
    if (value === undefined) return
    if (!/^[1-9]\d*$/.test(value) || !Number.isSafeInteger(Number(value))) throw new Error('Expected positive integer')
    return Number(value)
  }
  const { year, month, manifest } = v
  const tag = v.tag ?? year?.slice(0, 4) + '-' + month?.split('月')[0].padStart(2, '0')
  if (command === 'scan' && (!/^\d{4}年$/.test(year) || !/^(?:0?[1-9]|1[0-2])月[A-Z]{3}$/.test(month)
    || !/^[\w-]+$/.test(tag))) throw new Error('Invalid scan arguments')
  const orders = v.orders?.toUpperCase().split(',').map(order => order.trim())
  if (command === 'sync' && (!manifest || (v['keep-raw'] && v['clean-raw']) ||
    orders?.some(order => orderNumber(order) !== order))) throw new Error('Invalid sync arguments')
  const drive = v['drive-id'] ?? '1070'
  const base = v['base-url'] ?? process.env.PDS_BASE_URL ?? defaultBase
  if (!/^\d+$/.test(drive) || new URL(base).protocol !== 'https:' || v.workdir === '' ||
    v['protected-stages'] === '') throw new Error('Invalid options')
  return {
    command, year, month, tag, drive, base, orders, manifest, root: resolve(v.workdir ?? defaultRoot),
    concurrency: positive(v.concurrency) ?? 4, limitFiles: positive(v['limit-files']),
    limitOrders: positive(v['limit-orders']), clean: !!v['clean-raw'], init: !!v['init-cursor'],
    failOnError: !!v['fail-on-error'], protection: v['protected-stages'],
  }
}

export async function main(args) {
  const options = parse(args)
  options.protectedSet = protectedStages(options.protection ? await load(options.protection) : [])
  const client = createClient(options)
  await initialize(options.root)
  const result = await { scan, sync, delta }[options.command](client, options)
  if (result.failed) {
    console.error('Failed files: ' + result.failed + '. See state/failed.jsonl')
    if (options.failOnError) process.exitCode = 1
  }
  return result
}

if (import.meta.main) {
  try {
    console.log(JSON.stringify(await main(process.argv.slice(2))))
  } catch (error) {
    const safe = new Set([
      'Expected scan, sync or delta', 'Expected positive integer', 'Invalid scan arguments',
      'Invalid sync arguments', 'Invalid options', 'Invalid protected stages', 'Invalid protected stage',
      'Missing PDS_API_KEY', 'PDS retries exhausted', 'Folder missing', 'Invalid file metadata',
      'Invalid manifest item', 'SHA-1 mismatch', 'Size mismatch', 'Invalid dimensions', 'Missing cursor',
      'Cursor drive mismatch', 'Repeated cursor', 'Repeated marker', 'ffmpeg failed', 'ffprobe failed', 'cwebp failed',
    ])
    const status = safe.has(error.message) || /^PDS HTTP \d{3}$/.test(error.message)
      ? error.message : 'Check arguments, credentials, inputs and disk'
    console.error('PDS pipeline failed. ' + status)
    process.exitCode = 1
  }
}
