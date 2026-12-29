import { existsSync } from 'node:fs'
import { createRequire } from 'node:module'
import { parseArgs } from 'node:util'

const require = createRequire(import.meta.url)
const log = data=>console.log(JSON.stringify(data))
const usage = `node scripts/pds-cloud-backfill.mjs --months 2026-08,2025-01 (--dry-run | --apply)
  [--kinds stages,finished] [--concurrency 13] [--limit-orders N] [--recover-standard ORDER:STAGE] [--env-file .env]
  Recovery requires --kinds stages and one month. Only unpublished skipped_ineligible receipts with NULL or stage_guard reasons qualify.
  Months in 2025 or 2026. Order limit spans the whole run. Concurrency 1..13.
  Dry run lists PDS metadata and reads SQL only. Estimates assume 10s/image and 60s/video.
  Apply uses the backfill pool and commits complete stages. Exit 1 on processing failures.`

function positive(value) {
  if (!/^[1-9]\d*$/.test(value) || !Number.isSafeInteger(Number(value))) throw Error()
  return Number(value)
}

async function main() {
  const {values:v} = parseArgs({options:{
    months:{type:'string'}, kinds:{type:'string',default:'stages,finished'},
    concurrency:{type:'string',default:'13'},'limit-orders':{type:'string'},'env-file':{type:'string'},
    'recover-standard':{type:'string'},'dry-run':{type:'boolean'},apply:{type:'boolean'},help:{type:'boolean'}
  }})
  const target = ['../.medusa/server/src/','../dist/src/','../dist/','../src/']
    .map(base=>base+'lib/pds-media/cloud-backfill.js')
    .find(path=>existsSync(new URL(path,import.meta.url)))
  if (!target) { log({event:'build_missing'}); return 2 }
  const {runBackfill,parseStandardRecovery} = require(target)
  const {Pool} = require('pg')
  if (v.help) { console.log(usage); return 0 }
  const months = [...new Set(v.months?.split(','))]
  const kinds = [...new Set(v.kinds.split(','))]
  const concurrency = positive(v.concurrency)
  const limitOrders = v['limit-orders']===undefined ? undefined : positive(v['limit-orders'])
  if (!months.length || months.some(m=>!/^202[56]-(0[1-9]|1[0-2])$/.test(m)) ||
    kinds.some(k=>!['stages','finished'].includes(k)) || concurrency>13 || !!v.apply===!!v['dry-run']) throw Error()
  const recover = v['recover-standard']===undefined ? undefined : parseStandardRecovery(v['recover-standard'])
  if (recover && (months.length!==1 || v.kinds!=='stages' || limitOrders!==undefined)) throw Error()
  if (v['env-file']) process.loadEnvFile(v['env-file'])
  const required = ['DATABASE_URL','PDS_API_KEY']
  if (v.apply) required.push('MEDIA_PROCESSOR_URL','MEDIA_PROCESSOR_HMAC_SECRET')
  if (required.some(name=>!process.env[name])) throw Error()
  const db = new Pool({connectionString:process.env.DATABASE_URL,max:concurrency})
  db.on('error',()=>log({event:'database_error'}))
  try {
    const failed = await runBackfill(db,{months,kinds,concurrency,limitOrders,recover,apply:!!v.apply},log)
    return failed ? 1 : 0
  } finally { await db.end() }
}
main().then(code=>{process.exitCode=code}).catch(()=>{
  log({event:'backfill_failed',help:'--help'})
  process.exitCode=2
})
