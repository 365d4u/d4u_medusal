// node .medusa/server/src/scripts/export-flow-customers-from-biz.js --output <new-private-file>
// Export after refreshing the staging table. Keep the private file outside the checkout.
import { execFile } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { link, open, unlink } from 'node:fs/promises'
import { parseArgs, promisify } from 'node:util'
import { customerCandidates, type FlowProfile } from '../modules/customer-account/flow-customer-candidates'

const pageSize = 500
type PageRow = FlowProfile & { total:number, watermark:string }
const execute = promisify(execFile)

export function customerPageSql(offset: number) {
  if (!Number.isSafeInteger(offset) || offset < 0) throw new Error('Invalid offset')
  // Include owners without usable products in the global collision check. A fingerprint
  // of the projection guards against changes even when the profile count stays constant.
  return `SELECT * FROM (
    WITH profiles AS MATERIALIZED (
      SELECT c.customer_no,c.email,c.display_name,o.customer_no IS NOT NULL AS has_products
      FROM public.active_customers c
      LEFT JOIN (
        SELECT DISTINCT customer_no FROM public.new_products
        WHERE NOT (starts_with(product_no,'TEST_WEB_') AND coalesce(starts_with(product_name,'[Test]'),false))
          AND upper(regexp_replace(btrim(product_no),'^#[[:space:]]*','')) ~ '^[A-Z0-9][A-Z0-9 _/-]{0,79}$'
      ) o USING(customer_no)
    )
    SELECT x.*, s.total, s.watermark FROM profiles x
    CROSS JOIN (
      SELECT count(*)::int AS total, md5(jsonb_agg(c ORDER BY c.customer_no COLLATE "C")::text) AS watermark
      FROM profiles c
    ) s
    ORDER BY x.customer_no COLLATE "C" LIMIT ${pageSize} OFFSET ${offset}
  ) page`
}

async function bizPage(sql:string,signal?:AbortSignal): Promise<PageRow[]> {
  const { stdout } = await execute('biz',[
    'db','query','feishuorders','--project','flow_system','--max-rows',String(pageSize+1),'--sql',sql,
  ], {maxBuffer:16*1024*1024,timeout:120_000,signal})
  const result = JSON.parse(stdout)
  if (result.ok !== true || !Array.isArray(result.data?.rows) || result.data.truncated)
    throw new Error('Invalid Biz response')
  return result.data.rows
}

export async function exportFlowCustomers(output:string,read = bizPage,signal?:AbortSignal) {
  const profiles: FlowProfile[] = []
  const snapshot = new Date().toISOString()
  let total = 0, watermark = ''
  do {
    signal?.throwIfAborted()
    const rows = await read(customerPageSql(profiles.length),signal)
    signal?.throwIfAborted()
    if (!profiles.length) {
      total = rows[0]?.total
      watermark = rows[0]?.watermark
    }
    if (!Number.isSafeInteger(total) || total <= 0 || !watermark ||
        rows.length !== Math.min(pageSize,total-profiles.length) ||
        rows.some(row => row.watermark !== watermark || row.total !== total))
      throw new Error('Incomplete or changed Flow snapshot')
    profiles.push(...rows)
  } while (profiles.length < total)

  const candidates = customerCandidates(profiles,snapshot)
  if (!candidates.length) throw new Error('Empty candidate set')
  const temp = output + '.' + randomUUID() + '.part'
  const file = await open(temp,'wx',0o600)
  try {
    await file.chmod(0o600)
    await file.writeFile(candidates.map(row => JSON.stringify(row)).join('\n')+'\n',{ signal })
    await file.sync()
    signal?.throwIfAborted()
    await link(temp,output) // atomic, never follow or replace an existing output
  } finally {
    try { await file.close() } finally { await unlink(temp) }
  }
  const cleaned = candidates.filter(c => c.rule_source === 'B3_CLEAN').length
  return {profiles:total,exported:candidates.length,B2:candidates.length-cleaned,B3_CLEAN:cleaned}
}

async function main() {
  const { values } = parseArgs({options:{output:{type:'string'}}})
  if (!values.output) throw new Error('Missing output')
  const stop = new AbortController()
  const cancel = () => stop.abort()
  process.on('SIGINT',cancel)
  process.on('SIGTERM',cancel)
  try {
    return await exportFlowCustomers(values.output,bizPage,stop.signal)
  } finally {
    process.off('SIGINT',cancel)
    process.off('SIGTERM',cancel)
  }
}

if (require.main === module) {
  main().then(summary => console.log(JSON.stringify(summary))).catch(() => {
    console.error('Flow customer export failed. Check Biz access, snapshot consistency and a new --output path.')
    process.exitCode = 1
  })
}
