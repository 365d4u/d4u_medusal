import { createHash, randomUUID } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { appendFile, mkdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'

export const defaultRoot = '/Volumes/Xiaomi PSSD/media'
export async function initialize(root) {
  if (root === defaultRoot) await stat(dirname(root))
  for (const dir of ['raw', 'processed', 'state', 'reports']) {
    await mkdir(join(root, dir), { recursive: true, mode: 0o700 })
  }
}

export async function atomic(path, produce) {
  await mkdir(dirname(path), { recursive: true })
  const tmp = path + '.' + randomUUID() + '.tmp'
  try {
    await produce(tmp)
    await rename(tmp, path)
  } finally {
    await rm(tmp, { force: true })
  }
}

export const save = (path, data) => atomic(path, tmp =>
  writeFile(tmp, typeof data === 'string' ? data : JSON.stringify(data, null, 2), { mode: 0o600 }))
export const load = async path => JSON.parse(await readFile(path, 'utf8'))

export async function digest(path, algorithm = 'sha256') {
  const hash = createHash(algorithm)
  for await (const chunk of createReadStream(path)) hash.update(chunk)
  return hash.digest('hex')
}

export async function matches(path, hash, algorithm) {
  if (!hash) return false
  try { return await digest(path, algorithm) === hash.toLowerCase() }
  catch (error) { if (error.code !== 'ENOENT') throw error }
  return false
}

export function withDrive(row, manifestDrive) {
  const drive_id = row.drive_id || manifestDrive || '1070'
  if (!/^\d+$/.test(drive_id)) throw new Error('Invalid manifest item')
  return { ...row, drive_id: String(drive_id) }
}

export async function checkpoints(root, { readOnly = false } = {}) {
  const path = join(root, 'state/checkpoint.jsonl')
  let data = ''
  try { data = await readFile(path, 'utf8') }
  catch (error) { if (error.code !== 'ENOENT') throw error }
  // Only newline-terminated records have committed.
  if (data && !data.endsWith('\n')) {
    data = data.slice(0, data.lastIndexOf('\n') + 1)
    if (!readOnly) await save(path, data)
  }
  const key = row => [row.drive_id || '1070', row.file_id, row.pds_sha1 || row.revision_id, row.stage, row.order_no].join(':')
  const rows = new Map()
  for (const line of data.split('\n').filter(Boolean)) {
    const row = JSON.parse(line)
    rows.set(key(row), row)
  }
  let tail = Promise.resolve()
  return {
    get: row => rows.get(key(row)),
    fail({ order_no, file_id, stage }, error) {
      const record = { order_no, file_id, stage, r2_key: null, error_code: error.code,
        message: error.message, failed_at: new Date().toISOString() }
      tail = tail.then(() => appendFile(join(root, 'state/failed.jsonl'),
        JSON.stringify(record) + '\n', { mode: 0o600, flush: true }))
      return tail
    },
    commit(row) {
      tail = tail.then(async () => {
        await appendFile(path, JSON.stringify(row) + '\n', { mode: 0o600, flush: true })
        rows.set(key(row), row)
      })
      return tail
    },
  }
}
