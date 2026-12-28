import { createHash } from 'node:crypto'
import { existsSync } from 'node:fs'

export const statusField = '新官网同步状态'
const fields = ['产品编号', '时间', '每日出货素材', 'no post']
const api = 'https://open.feishu.cn/open-apis'
const table = '/bitable/v1/apps/Kp2UbhyeYaFFEhsA7Odct6jSnYg/tables/tbl536M9TLTNFDcV'

export class SyncError extends Error {}
export const reason = (error: unknown) => error instanceof SyncError ? error.message : 'INTERNAL'
export type Attachment = { token: string; extra?: string }
export type Row = {
  id: string; code: string; time: number; blocked: boolean; status: string
  files: Attachment[]; fingerprint: string; error?: string
  related?: { id:string; status:string }[]
}

export function fieldText(value: any): string {
  if (Array.isArray(value)) return value.map(fieldText).join('').trim()
  if (value && typeof value === 'object') return fieldText(value.value ?? value.text ?? value.name ?? value.timestamp)
  return String(value ?? '').trim()
}

export function hidden(value: any): boolean {
  if (Array.isArray(value)) return value.some(hidden) || hidden(fieldText(value))
  if (value && typeof value === 'object') {
    if ('value' in value) return hidden(value.value)
    if ('text' in value || 'name' in value) return hidden(value.text ?? value.name)
    throw new SyncError('UNKNOWN_VISIBILITY')
  }
  return value === true || /NO[\s_-]*POST/i.test(fieldText(value))
}

function attachment(file: any): Attachment {
  const token = file?.file_token
  if (typeof token !== 'string' || !/^[\w-]{1,240}$/.test(token)) throw new SyncError('INVALID_MEDIA')
  // Only forward the Bitable permission parameter, never fetch a URL supplied by a cell.
  for (const raw of [file.url, file.tmp_url]) {
    if (typeof raw !== 'string' || !URL.canParse(raw)) continue
    const extra = new URL(raw).searchParams.get('extra')
    if (extra) return { token, extra }
  }
  return { token }
}

export function normalize(record: any): Row {
  const id = record?.record_id, data = record?.fields
  if (typeof id !== 'string' || !/^rec[\w-]{1,120}$/.test(id) || !data || typeof data !== 'object' || Array.isArray(data))
    throw new SyncError('INVALID_RECORD')
  const code = fieldText(data['产品编号'])
  const date = fieldText(data['时间'])
  let time = /^\d+$/.test(date) ? Number(date) : Date.parse(date)
  if (time < 1e12) time *= 1000
  const blocked = hidden(data['no post'])
  const raw = data['每日出货素材']?.value ?? data['每日出货素材']
  const files: Attachment[] = []
  let error: string | undefined
  if (!blocked) {
    if (!/^[A-Za-z0-9_#./+ -]{1,120}$/.test(code) || !/[A-Za-z0-9]/.test(code)) error = 'INVALID_CODE'
    else if (!(time >= Date.UTC(2000,0) && time <= Date.UTC(2100,0))) error = 'INVALID_TIME'
    else if (!Array.isArray(raw) || !raw.length || raw.length > 50) error = 'INVALID_MEDIA'
    else {
      try { for (const file of raw) files.push(attachment(file)) }
      catch { error = 'INVALID_MEDIA' }
    }
  }
  const fingerprint = createHash('sha256').update(JSON.stringify([code,time,blocked,files.map(f=>f.token)])).digest('hex')
  return { id, code, time, blocked, files, fingerprint, error, status:fieldText(data[statusField]) }
}

// The source table may put individual photos of one shipment on separate rows.
export function groupPhotos(rows:Row[]) {
  const groups = new Map<string,Row>()
  const result:Row[] = []
  for (const row of rows) {
    if (row.error || row.blocked) { result.push(row); continue }
    const key = JSON.stringify([row.code.toUpperCase(),row.time])
    const group = groups.get(key)
    if (!group) {
      const first = { ...row, files:[...row.files] }
      groups.set(key,first)
      result.push(first)
      continue
    }
    group.related ??= []
    group.related.push({ id:row.id, status:row.status })
    for (const file of row.files) if (!group.files.some(f=>f.token===file.token)) group.files.push(file)
    group.fingerprint = createHash('sha256').update(group.fingerprint + row.fingerprint).digest('hex')
    if (group.files.length > 50) group.error = 'INVALID_MEDIA'
  }
  return result
}

export function configured(env = process.env) {
  return env.DAILY_FEISHU_ENABLED === 'true' && env.BUSINESS_ENVIRONMENT === 'production' &&
    (!env.DAILY_FEISHU_READY_FILE || existsSync(env.DAILY_FEISHU_READY_FILE)) &&
    !!env.DAILY_FEISHU_APP_ID?.trim() && !!env.DAILY_FEISHU_APP_SECRET?.trim()
}

export async function connectFeishu(transport = fetch, env = process.env) {
  if (!configured(env)) throw new SyncError('DISABLED')
  let token = ''
  async function call(path: string, code: string, body?: unknown) {
    try {
      const response = await transport(api + path, {
        method: body ? 'POST' : 'GET', redirect: 'error', signal: AbortSignal.timeout(15000),
        headers: { 'Content-Type':'application/json', ...(token ? { Authorization:'Bearer ' + token } : {}) },
        body: body ? JSON.stringify(body) : undefined,
      })
      if (!response.ok) throw new SyncError(code + '_' + response.status)
      const json = await response.json()
      if (json?.code !== 0) throw new SyncError(code + (Number.isInteger(json?.code) ? '_' + json.code : ''))
      return json
    } catch (error) {
      if (error instanceof SyncError) throw error
      throw new SyncError(code)
    }
  }
  const auth = await call('/auth/v3/tenant_access_token/internal', 'AUTH', {
    app_id: env.DAILY_FEISHU_APP_ID, app_secret: env.DAILY_FEISHU_APP_SECRET,
  })
  token = auth.tenant_access_token
  if (!token) throw new SyncError('AUTH')

  async function pages(path: string, body?: unknown) {
    const items: any[] = [], seen = new Set<string>()
    let cursor = ''
    do {
      const query = '?page_size=' + (body ? 500 : 100) + (cursor ? '&page_token=' + encodeURIComponent(cursor) : '')
      const { data } = await call(table + path + query, 'READ', body)
      if (!Array.isArray(data?.items) || typeof data.has_more !== 'boolean') throw new SyncError('INVALID_PAGE')
      items.push(...data.items)
      if (!data.has_more) break
      cursor = data.page_token
      if (!cursor || seen.has(cursor) || seen.size >= 499) throw new SyncError('INVALID_PAGE')
      seen.add(cursor)
    } while (cursor)
    return items
  }

  let statusType: number | undefined
  return {
    async read() {
      const columns = await pages('/fields')
      if (!fields.every(name => columns.some(c => c.field_name === name))) throw new SyncError('MISSING_FIELD')
      statusType = columns.find(c => c.field_name === statusField)?.type
      const rows = (await pages('/records/search', {
        automatic_fields:false, field_names:statusType === 1 ? [...fields,statusField] : fields,
      })).map(normalize)
      if (!rows.length || new Set(rows.map(r=>r.id)).size !== rows.length) throw new SyncError('INVALID_PAGE')
      return groupPhotos(rows)
    },
    async write(updates: Map<string,string>) {
      if (!updates.size) return
      if (statusType === undefined) {
        await call(table + '/fields','STATUS_FIELD',{ field_name:statusField, type:1 })
        statusType = 1
      }
      if (statusType !== 1) throw new SyncError('STATUS_TYPE')
      const records = Array.from(updates, ([record_id,status]) => ({ record_id, fields:{ [statusField]:status } }))
      for (let i=0; i<records.length; i+=100) {
        const batch = records.slice(i,i+100)
        const result = await call(table + '/records/batch_update','WRITE',{ records:batch })
        if (result.data?.records?.length !== batch.length) throw new SyncError('WRITE')
      }
    },
    async download(file: Attachment) {
      const query = file.extra ? '?extra=' + encodeURIComponent(file.extra) : ''
      const response = await transport(api + '/drive/v1/medias/' + file.token + '/download' + query, {
        headers:{ Authorization:'Bearer ' + token }, redirect:'error', signal:AbortSignal.timeout(45000),
      }).catch(() => { throw new SyncError('DOWNLOAD') })
      if (!response.ok || !response.body) throw new SyncError('DOWNLOAD_' + response.status)
      const reader = response.body.getReader()
      const chunks: Buffer[] = []
      let size = 0
      try {
        for (;;) {
          const { done, value } = await reader.read()
          if (done) break
          size += value.length
          if (size > 50 * 1024 ** 2) throw new SyncError('TOO_LARGE')
          chunks.push(Buffer.from(value.buffer, value.byteOffset, value.byteLength))
        }
        return Buffer.concat(chunks, size)
      } finally { await reader.cancel().catch(()=>{}) }
    },
  }
}
