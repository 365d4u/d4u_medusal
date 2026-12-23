// Run standalone on a Biz-authorized workstation with --output <new-private-file>.
import { parseArgs } from 'node:util'
import { bizPage, pageSize, publishSnapshot, readCustomerPages } from './export-flow-customers-from-biz'
import { validateMirror, type FlowCustomerProfile } from '../modules/customer-account/flow-customer-mirror'

type Page = Omit<FlowCustomerProfile,'snapshot_at'> & { total:number, watermark:string }

export function customerMirrorPageSql(offset:number) {
  if (!Number.isSafeInteger(offset) || offset < 0) throw new Error('Invalid page')
  return `SELECT * FROM (
    WITH profiles AS MATERIALIZED (
      SELECT upper(btrim(customer_no)) AS flow_cus_id, nullif(btrim(crm_id),'') AS crm_id,
        display_name, phone::text, current_contact_channel::text AS contact_channel,
        email AS raw_email, merged_into_customer_no AS merged_into_cus_id,
        to_char(updated_at AT TIME ZONE 'Asia/Shanghai' AT TIME ZONE 'UTC',
          'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS source_updated_at
      FROM public.active_customers
    )
    SELECT p.*, w.total, w.watermark FROM profiles p
    CROSS JOIN (
      SELECT count(*)::int AS total, md5(jsonb_agg(c ORDER BY c.flow_cus_id COLLATE "C")::text) AS watermark
      FROM profiles c
    ) w
    ORDER BY p.flow_cus_id COLLATE "C" LIMIT ${pageSize} OFFSET ${offset}
  ) page`
}

export async function exportCustomerMirror(output:string,read = bizPage<Page>,signal?:AbortSignal) {
  const snapshot_at = new Date().toISOString()
  const pages = await readCustomerPages(customerMirrorPageSql,read,signal)
  const rows = validateMirror(pages.map(row => ({...row,snapshot_at})))
  const sha256 = await publishSnapshot(output,rows,signal)
  return {customers:rows.length,with_crm_id:rows.filter(row => row.crm_id).length,sha256}
}

async function main() {
  const {values} = parseArgs({options:{output:{type:'string'}}})
  if (!values.output) throw new Error('Missing output')
  const stop = new AbortController()
  process.once('SIGINT',() => stop.abort())
  process.once('SIGTERM',() => stop.abort())
  return exportCustomerMirror(values.output,bizPage<Page>,stop.signal)
}

if (require.main === module) main().then(result => console.log(JSON.stringify(result))).catch(() => {
  console.error('Customer mirror export failed. Check Biz access, snapshot consistency and output path.')
  process.exitCode = 1
})
