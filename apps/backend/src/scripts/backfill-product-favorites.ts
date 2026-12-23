import { writeFile } from 'node:fs/promises'
import { parseArgs } from 'node:util'
import type { ExecArgs } from '@medusajs/framework/types'
import { accountDatabase } from '../modules/customer-account/database'
import type { Connection } from '../modules/customization/store'
import { favoriteTotal, legacyFavorites } from '../modules/legacy-content/product-favorites'
import { database } from '../modules/payment-shared/security'

export function backfillOptions(args: string[]) {
  const {values} = parseArgs({args,options:{
    'dry-run':{type:'boolean'}, apply:{type:'boolean'}, 'report-json':{type:'string'},
  }})
  if (values.apply && values['dry-run']) throw new Error('Use either --dry-run or --apply')
  return {apply:values.apply === true,reportJson:values['report-json']}
}

type Product = {
  product_id: string
  legacy: unknown
  live_wishlist_count: number
  historical_offset: number | null
  wishlist_count: number | null
  guest_count: number | null
}

// Run in one transaction. Writers insert/verify their stat before changing membership,
// so this lock waits for earlier clicks and keeps later clicks out of the snapshot.
// Catalog SELECTs remain available throughout. Dry runs only need one statement.
export async function backfillProductFavorites(tx: Connection, apply = false) {
  if (apply) await tx.query('LOCK TABLE d4u_product_favorite_stat IN SHARE ROW EXCLUSIVE MODE')
  const {rows} = await tx.query<Product>(`WITH live AS (
    SELECT item.id #>> '{}' AS product_id,count(DISTINCT w.key)::integer AS n
    FROM d4u_content_record w CROSS JOIN LATERAL jsonb_array_elements(
      CASE WHEN jsonb_typeof(w.payload->'ids')='array' THEN w.payload->'ids' ELSE '[]'::jsonb END
    ) item(id)
    WHERE w.deleted_at IS NULL AND w.key LIKE 'wishlist:%' AND jsonb_typeof(item.id)='string'
    GROUP BY item.id
  )
  SELECT p.id AS product_id,p.metadata#>'{legacy,favorites_count}' AS legacy,
    coalesce(live.n,0) AS live_wishlist_count,s.historical_offset,s.wishlist_count,s.guest_count
  FROM product p LEFT JOIN live ON live.product_id=p.id
    LEFT JOIN d4u_product_favorite_stat s ON s.product_id=p.id
  WHERE p.deleted_at IS NULL`)

  const counts = {scanned:rows.length,with_legacy:0,with_wishlist:0,created:0,corrected:0,skipped:0}
  const changes: {product_id:string; historical_offset:number; wishlist_count:number}[] = []
  const samples = rows.map(row=>{
    const {product_id,live_wishlist_count} = row
    const legacy_favorites_count = legacyFavorites(row.legacy)
    const historical_offset = row.historical_offset ?? Math.max(0,legacy_favorites_count-live_wishlist_count)
    const favorites_count = favoriteTotal({historical_offset,wishlist_count:live_wishlist_count,guest_count:row.guest_count ?? 0})
    if (legacy_favorites_count) counts.with_legacy++
    if (live_wishlist_count) counts.with_wishlist++
    const create = row.wishlist_count === null && favorites_count > 0
    const correct = row.wishlist_count !== null && row.wishlist_count !== live_wishlist_count
    if (create || correct) {
      counts[create ? 'created' : 'corrected']++
      changes.push({product_id,historical_offset,wishlist_count:live_wishlist_count})
    } else counts.skipped++
    return {product_id,legacy_favorites_count,live_wishlist_count,historical_offset,favorites_count}
  })

  if (apply && changes.length) {
    await tx.query(`INSERT INTO d4u_product_favorite_stat AS s (product_id,historical_offset,wishlist_count)
      SELECT product_id,historical_offset,wishlist_count FROM jsonb_to_recordset($1::jsonb)
        AS changes(product_id text,historical_offset integer,wishlist_count integer)
      ON CONFLICT (product_id) DO UPDATE SET wishlist_count=EXCLUDED.wishlist_count,updated_at=now()
      WHERE s.wishlist_count <> EXCLUDED.wishlist_count`,[JSON.stringify(changes)])
  }
  const top5 = samples.sort((a,b)=>b.favorites_count-a.favorites_count || a.product_id.localeCompare(b.product_id)).slice(0,5)
  return {mode:apply ? 'apply' : 'dry-run',counts,top5}
}

export default async function backfill({args}: ExecArgs) {
  // Medusa 2.23.2 can leave flags after "--" in process.argv only.
  const separator = process.argv.indexOf('--')
  const options = backfillOptions(separator < 0 ? args : process.argv.slice(separator+1))
  const db = accountDatabase(database(process.env.DATABASE_URL!))
  const report = await db.run(work=>work.transaction(tx=>backfillProductFavorites(tx,options.apply)))
  const json = JSON.stringify(report,null,2)
  if (options.reportJson) await writeFile(options.reportJson,json+'\n',{mode:0o600})
  console.log(json)
}
