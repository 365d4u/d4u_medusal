import { writeFile } from 'node:fs/promises'
import { parseArgs } from 'node:util'
import type { ExecArgs, IPricingModuleService, MedusaContainer } from '@medusajs/framework/types'
import { ContainerRegistrationKeys, Modules } from '@medusajs/framework/utils'
import { highCustomTree } from '../lib/storefront-categories'
import { legacyHighCustom } from '../lib/storefront-pricing'
import { database } from '../modules/payment-shared/security'
import { getProductSpecByProductId, listProductSpecsByProductIds, upsertProductSpec } from '../modules/customization/product-specs'
import type { Connection } from '../modules/customization/store'
import { MAX_ORDER_CENTS, type CustomProductPricingSpec } from '../shared/contracts'

const actor = 'migration:legacy-high-custom-v1'
type Candidate = {
  id: string
  handle: string
  title: string
  metadata?: Record<string,any> | null
  is_high_custom?: boolean
  category_handles?: string[]
  shared_price_set?: boolean
}
type NativePrice = {
  id: string
  amount: unknown
  currency_code: string
  price_list_id?: string | null
  rules_count?: number | null
  min_quantity?: unknown
  max_quantity?: unknown
}
type PricedProduct = Candidate & { prices: NativePrice[] }

export function migrationOptions(args: string[]) {
  const {values} = parseArgs({args,options:{
    'dry-run':{type:'boolean'}, apply:{type:'boolean'}, 'report-json':{type:'string'},
    'allow-unexpected-prices':{type:'boolean'},
  }})
  if (values.apply && values['dry-run']) throw new Error('Use either --dry-run or --apply')
  return {apply:values.apply === true, allowUnexpectedPrices:values['allow-unexpected-prices'] === true,
    reportJson:values['report-json']}
}

function excludedCategory(value: unknown) {
  return /^(ready-to-ship|semi-custom|signature-designs?|fullsemi)$/.test(String(value).trim().toLowerCase().replace(/[ _]+/g,'-'))
}

export function migrationCandidate(p: Candidate) {
  const legacy = p.metadata?.legacy
  const excluded = [p.metadata?.is_ready_to_ship,legacy?.is_ready_to_ship,p.metadata?.is_semi,legacy?.is_semi,
    legacy?.is_semi_custom,legacy?.semi_full_payment_only].some(v=>/^(true|yes|1)$/i.test(String(v)))
  if (!legacyHighCustom(p) || excluded) return false
  return ![p.category_handles,legacy?.category_slugs,legacy?.categories].some(values=>
    Array.isArray(values) && values.some(v=>excludedCategory(v?.slug ?? v) || excludedCategory(v?.name)))
}

async function candidates(db: Connection) {
  // Include category ancestors for exclusions even if their storefront visibility changed.
  const {rows} = await db.query<Candidate>(`WITH RECURSIVE ${highCustomTree}, ancestry AS (
    SELECT pc.product_id,c.id,c.parent_category_id,c.handle,c.name FROM product_category_product pc
      JOIN product_category c ON c.id=pc.product_category_id AND c.deleted_at IS NULL
    UNION SELECT a.product_id,c.id,c.parent_category_id,c.handle,c.name FROM ancestry a
      JOIN product_category c ON c.id=a.parent_category_id AND c.deleted_at IS NULL
  )
  SELECT p.id,p.handle,p.title,p.metadata,
    EXISTS(SELECT 1 FROM product_category_product pc JOIN high_custom h ON h.id=pc.product_category_id
      WHERE pc.product_id=p.id) AS is_high_custom,
    ARRAY(SELECT unnest(ARRAY[a.handle,a.name]) FROM ancestry a WHERE a.product_id=p.id) AS category_handles,
    EXISTS(SELECT 1 FROM product_variant v JOIN product_variant_price_set l ON l.variant_id=v.id
      JOIN product_variant_price_set other ON other.price_set_id=l.price_set_id AND other.variant_id<>v.id
      WHERE v.product_id=p.id AND v.deleted_at IS NULL AND l.deleted_at IS NULL AND other.deleted_at IS NULL) AS shared_price_set
  FROM product p WHERE p.deleted_at IS NULL AND (
    p.metadata#>'{legacy,category_slugs}' ? 'high-custom' OR EXISTS (
      SELECT 1 FROM product_category_product pc JOIN high_custom h ON h.id=pc.product_category_id WHERE pc.product_id=p.id))
  ORDER BY p.id`)
  return rows.filter(migrationCandidate)
}

export async function readMigrationProducts(db: Connection, container: MedusaContainer) {
  const query = container.resolve(ContainerRegistrationKeys.QUERY)
  const selected = await candidates(db)
  const products: PricedProduct[] = []
  for (let i=0; i<selected.length; i+=100) {
    const page = selected.slice(i,i+100)
    const {data} = await query.graph({entity:'product', filters:{id:page.map(p=>p.id)}, pagination:{take:page.length},
      fields:['id','variants.id','variants.price_set.id','variants.price_set.prices.*']})
    const byId = new Map(data.map(p=>[p.id,p]))
    for (const p of page) {
      const variants = byId.get(p.id)?.variants
      if (!Array.isArray(variants)) throw new Error('Missing variants for '+p.id)
      const prices = variants.flatMap(v=>{
        if (!v?.price_set) return []
        if (!Array.isArray(v.price_set.prices)) throw new Error('Missing prices for '+p.id)
        return v.price_set.prices
      }) as NativePrice[]
      products.push({...p,prices})
    }
  }
  return products
}

function classify(p: PricedProduct) {
  if (!p.prices.length) return {bucket:'unpriced',deposit:null} as const
  // Medusa 2.23.2 graph amounts and calculatePrices are both major units.
  // Mixed amounts, conditional prices and shared sets are never safe to remove.
  const amount = Number(p.prices[0].amount)
  const cents = Math.round(amount * 100)
  const simple = !p.shared_price_set && cents > 0 && cents <= MAX_ORDER_CENTS && cents/100 === amount &&
    p.prices.every(price=>price.id && price.currency_code === 'usd' && Number(price.amount) === amount &&
      !price.price_list_id && !price.rules_count && price.min_quantity == null && price.max_quantity == null)
  if (simple && (amount === 50 || amount === 100)) return {bucket:'deposit',deposit:cents} as const
  return {bucket:'unexpected',deposit:simple ? cents : null} as const
}

// On a long run an editor could replace/reprice a SKU after the graph read.
// Recheck the exact live set, currency, amounts and ownership immediately before removal.
export async function unchangedNativePrices(db: Connection, productId: string, ids: string[], cents: number) {
  const {rows} = await db.query(`SELECT p.id, p.id=ANY($2::text[]) AND p.currency_code='usd'
      AND p.amount*100=$3 AND p.price_list_id IS NULL AND coalesce(p.rules_count,0)=0
      AND p.min_quantity IS NULL AND p.max_quantity IS NULL
      AND NOT EXISTS (SELECT 1 FROM price_rule pr WHERE pr.price_id = p.id AND pr.deleted_at IS NULL)
      AND NOT EXISTS (SELECT 1 FROM product_variant_price_set other WHERE other.price_set_id=l.price_set_id
        AND other.variant_id<>v.id AND other.deleted_at IS NULL) AS matches
    FROM product_variant v JOIN product_variant_price_set l ON l.variant_id=v.id AND l.deleted_at IS NULL
    JOIN price p ON p.price_set_id=l.price_set_id AND p.deleted_at IS NULL
    WHERE v.product_id=$1 AND v.deleted_at IS NULL`,[productId,ids,cents])
  return rows.length === ids.length && rows.every(r=>r.matches)
}

function migrationMatch(spec: CustomProductPricingSpec | null, deposit: number | null) {
  return spec?.updated_by === actor && spec.pricing_mode === 'custom_quote' && spec.currency_code === 'usd' &&
    spec.deposit_cents === deposit && spec.estimated_total_min_cents === null && spec.estimated_total_max_cents === null &&
    spec.estimated_price_note === null && spec.self_serve_deposit_enabled === (deposit !== null)
}

type Run = {
  db: Connection
  products: PricedProduct[]
  pricing: Pick<IPricingModuleService,'removePrices'>
  verifyPrices?: typeof unchangedNativePrices
  apply?: boolean
  allowUnexpectedPrices?: boolean
}

export async function runCustomProductPricingMigration({db,products,pricing,verifyPrices=unchangedNativePrices,apply=false,allowUnexpectedPrices=false}: Run) {
  const selected = products.filter(migrationCandidate)
  const specs = await listProductSpecsByProductIds(db,selected.map(p=>p.id))
  const counts = {deposit:0,unpriced:0,unexpected:0,inserted:0,removed_prices:0,skipped:0}
  const items = selected.map(p=>{
    const {bucket,deposit} = classify(p)
    counts[bucket]++
    const spec = specs.get(p.id)
    let action = 'insert'
    if (spec && !migrationMatch(spec,deposit)) action = 'preserve_spec'
    else if (bucket === 'unexpected' && (!allowUnexpectedPrices || deposit === null)) action = 'review'
    else if (spec) action = deposit === null ? 'unchanged' : 'resume_removal'
    return {product_id:p.id,handle:p.handle,title:p.title,bucket,action,deposit_cents:deposit,
      prices:p.prices.map(price=>({id:price.id,currency_code:price.currency_code,amount:Number(price.amount)}))}
  })
  for (const item of items) {
    if (item.action !== 'insert' && item.action !== 'resume_removal') { counts.skipped++; continue }
    if (!apply) continue
    const ids = item.prices.map(price=>price.id)
    if (ids.length && !await verifyPrices(db,item.product_id,ids,item.deposit_cents!)) {
      item.action = 'prices_changed'
      counts.skipped++
      continue
    }
    if (item.action === 'insert') {
      // Commit first. If removePrices fails the next run resumes only an exact migration match.
      const inserted = await upsertProductSpec(db,{product_id:item.product_id,pricing_mode:'custom_quote',
        currency_code:'usd',deposit_cents:item.deposit_cents,updated_by:actor},true)
      if (!inserted) { item.action = 'concurrent_edit'; counts.skipped++; continue }
      counts.inserted++
    }
    if (ids.length) {
      const current = await getProductSpecByProductId(db,item.product_id)
      if (!migrationMatch(current,item.deposit_cents)) {
        item.action = 'concurrent_edit'
        counts.skipped++
        continue
      }
      await pricing.removePrices(ids)
      counts.removed_prices += ids.length
    }
  }
  return {mode:apply ? 'apply' : 'dry-run',allowUnexpectedPrices,counts,items}
}

export default async function migrate({container,args}: ExecArgs) {
  // Medusa 2.23.2 can leave flags after "--" in process.argv only.
  const separator = process.argv.indexOf('--')
  const options = migrationOptions(separator < 0 ? args : process.argv.slice(separator+1))
  const db = database(process.env.DATABASE_URL!)
  const products = await readMigrationProducts(db,container)
  const report = await runCustomProductPricingMigration({...options,db,products,pricing:container.resolve(Modules.PRICING)})
  const json = JSON.stringify(report,null,2)
  if (options.reportJson) await writeFile(options.reportJson,json+'\n',{mode:0o600})
  console.log(json)
}
