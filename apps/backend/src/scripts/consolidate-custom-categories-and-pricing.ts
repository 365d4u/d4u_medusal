import { writeFile } from 'node:fs/promises'
import { isDeepStrictEqual, parseArgs } from 'node:util'
import type { ExecArgs, IPricingModuleService, IProductModuleService } from '@medusajs/framework/types'
import { Modules } from '@medusajs/framework/utils'
import { highCustomTree } from '../lib/storefront-categories'
import { CUSTOMIZATION_MODULE } from '../modules/customization'
import type CustomizationService from '../modules/customization/service'
import type { Connection } from '../modules/customization/store'
import { database, sha256 } from '../modules/payment-shared/security'
import { MAX_ORDER_CENTS, type CustomProductPricingSpec } from '../shared/contracts'

export function consolidationOptions(args: string[]) {
  const {values} = parseArgs({args, options:{
    'dry-run':{type:'boolean'}, apply:{type:'boolean'}, 'report-json':{type:'string'},
  }})
  if (values.apply && values['dry-run']) throw new Error('Use either --dry-run or --apply')
  return {apply:values.apply === true, reportJson:values['report-json']}
}

type Category = {
  id: string
  handle: string
  parent_category_id: string | null
  is_active: boolean
  is_internal: boolean
}
type Product = { id:string; handle:string; category_ids:string[]; ready:boolean }

// Exact paths relative to high-custom. The similarly named Others leaves
// belong to different families and must never be resolved by display name.
const targets = new Map<string,string[]>([
  ['semi-custom',[]],
  ['fullsemi',['ring']],

  ['bracelet-personalized',['bracelet']],
  ['bangle-bracelet-personalized',['bracelet','bangle']],
  ['cuban-bracelet-personalized',['bracelet','cuban-bracelet']],
  ['dragon-scale-bracelet-personalized',['bracelet','dragon-scale-bracelet']],
  ['infinity-bracelet-personalized',['bracelet','infinity-bracelet']],
  ['letters-bracelet-personalized',['bracelet','letters']],
  ['others-bracelet-personalized',['bracelet','others-bracelet']],
  ['rope-bracelet-personalized',['bracelet','rope-bracelet']],
  ['tennis-bracelet-personalized',['bracelet','tennis-bracelet']],

  ['chain-personalized',['chain']],
  ['bead-chain-personalized',['chain','bead']],
  ['box-chain-personalized',['chain','box']],
  ['cuban-chain-personalized',['chain','cuban']],
  ['dragon-scale-chain-personalized',['chain','dragon-scale']],
  ['infinity-chain-personalized',['chain','infinity']],
  ['others-chain-personalized',['chain','others']],
  ['rope-chain-personalized',['chain','rope']],
  ['tennis-chain-personalized',['chain','tennis']],

  ['earrings-personalized',['earrings']],
  ['glasses-personalized',['glasses']],
  ['grillz-personalized',['grillz']],
  ['group-product-personalized',['group-product']],

  ['pendant-personalized',['pendant']],
  ['circle-pendant-personalized',['pendant','circle']],
  ['dogtag-pendant-personalized',['pendant','dogtag']],
  ['logo-pendant-personalized',['pendant','logo']],
  ['multiple-letters-pendant-personalized',['pendant','multiple-letters']],
  ['others-pendant-personalized',['pendant','others-pendant']],
  ['photo-pendant-personalized',['pendant','photo']],
  ['single-letters-pendant-personalized',['pendant','single-letters']],
  ['vertical-pendant-personalized',['pendant','vertical']],

  ['ring-personalized',['ring']],
  ['band-ring-personalized',['ring','band']],
  ['big-pointer',['ring','big-pointer-ring']],
  ['champion-ring-personalized',['ring','champion']],
  ['cocktail-ring-personalized',['ring','cocktail']],
  ['letters-ring-personalized',['ring','letters-ring']],
  ['others-ring-personalized',['ring','others-ring']],

  ['watch-personalized',['watch']],
])
const suffix = '-personalized'
const targetParents = new Map([...targets.values()].filter(path=>path.length === 2).map(([parent,leaf])=>[leaf,parent]))

export function customTaxonomy(categories: Category[]) {
  const byId = new Map(categories.map(c=>[c.id,c]))
  const byHandle = new Map(categories.map(c=>[c.handle,c]))
  const root = byHandle.get('high-custom')
  if (!root?.is_active || root.is_internal) throw new Error('Missing public high-custom category')

  function lineage(c: Category | undefined) {
    const path: Category[] = []
    while (c) {
      if (path.includes(c)) throw new Error('Category cycle at '+c.handle)
      path.push(c)
      if (!c.parent_category_id) break
      c = byId.get(c.parent_category_id)
    }
    return path
  }

  const source = new Map<string,string[]>()
  const publicPaths = new Map<string,string[]>()
  const ready = new Set<string>()
  const custom = new Set<string>()
  for (const c of categories) {
    const path = lineage(c)
    // Stock protection applies even if a stock ancestor was hidden after import.
    if (path.some(a=>a.handle === 'ready-to-ship')) {
      ready.add(c.id)
      continue
    }
    // Membership in Custom always wins over a legacy-looking handle, even
    // beneath an inactive or internal ancestor. Never retire a Custom node.
    if (path.includes(root)) {
      if (path.every(a=>a.is_active)) {
        custom.add(c.id)
        if (path.every(a=>!a.is_internal))
          publicPaths.set(c.handle,path.slice(0,path.indexOf(root)).reverse().map(a=>a.handle))
      }
      continue
    }
    if (!c.is_active) continue
    const legacy = path.map(a=>a.handle).filter(h=>targets.has(h) || h.endsWith(suffix))
    if (legacy.length) source.set(c.id,legacy.reverse())
  }
  if (!publicPaths.has(root.handle)) throw new Error('Invalid high-custom ancestry')

  function destination(legacy: string[]) {
    let path: string[] = []
    for (const handle of legacy) {
      const exact = targets.get(handle)
      if (!exact) {
        // Unknown mirrors may reuse an existing public descendant. Never
        // invent a leaf or select a namesake from a different family.
        const found = publicPaths.get(handle.slice(0,-suffix.length))
        if (found && path.every((part,i)=>found[i] === part)) path = found
        continue
      }
      path = []
      for (const part of exact) {
        const found = publicPaths.get(part)
        if (!byHandle.has(part)) path = [...path,part]
        else if (found && path.every((ancestor,i)=>found[i] === ancestor)) path = found
        else throw new Error('Target is not a public Custom category: '+part)
      }
    }
    return path
  }

  function plan(p: Product) {
    const stock = p.ready || p.category_ids.some(id=>ready.has(id))
    const remove = p.category_ids.filter(id=>source.has(id))
    const keep = p.category_ids.filter(id=>!source.has(id))
    const add = new Set<string>()
    if (!stock && remove.length) {
      add.add('high-custom')
      for (const id of remove) {
        for (const handle of destination(source.get(id)!)) add.add(handle)
      }
      for (const id of keep) {
        const existing = byId.get(id)
        if (existing) add.delete(existing.handle)
      }
    }
    return {stock,keep,remove,add:[...add]}
  }
  return {byId,byHandle,root,source,custom,plan}
}

async function products(db: Connection, categories: string[], id?: string) {
  // Read the complete membership, including unrelated and hidden categories.
  // updateProducts replaces only category_ids. Tags and Woo audit metadata stay intact.
  // A category can move to stock without changing any direct product links.
  const {rows} = await db.query<Product & {is_high_custom:boolean}>(`WITH RECURSIVE ${highCustomTree}, stock(id) AS (
      SELECT id FROM product_category WHERE handle='ready-to-ship' AND deleted_at IS NULL
      UNION SELECT c.id FROM product_category c JOIN stock s ON c.parent_category_id=s.id
        WHERE c.deleted_at IS NULL
    )
    SELECT p.id,p.handle,
      EXISTS(SELECT 1 FROM product_category_product pc JOIN high_custom h ON h.id=pc.product_category_id
        WHERE pc.product_id=p.id) AS is_high_custom,
      ARRAY(SELECT pc.product_category_id FROM product_category_product pc
        JOIN product_category c ON c.id=pc.product_category_id AND c.deleted_at IS NULL
        WHERE pc.product_id=p.id ORDER BY pc.product_category_id) AS category_ids,
      (EXISTS(SELECT 1 FROM product_category_product pc JOIN stock s ON s.id=pc.product_category_id
        WHERE pc.product_id=p.id)
        OR coalesce(p.metadata->>'is_ready_to_ship','') ~* '^(true|yes|1)$'
        OR coalesce(p.metadata#>>'{legacy,is_ready_to_ship}','') ~* '^(true|yes|1)$'
        OR coalesce(p.metadata#>'{legacy,category_slugs}' ? 'ready-to-ship',false)
        OR coalesce(p.metadata#>'{legacy,categories}' @> '[{"slug":"ready-to-ship"}]',false)) AS ready
    FROM product p WHERE p.deleted_at IS NULL AND ($2::text IS NULL OR p.id=$2)
      AND EXISTS (SELECT 1 FROM product_category_product pc
        WHERE pc.product_id=p.id AND pc.product_category_id=ANY($1::text[]))
    ORDER BY p.id`,[categories,id ?? null])
  return rows
}

type Price = {
  id: string
  amount: string | number
  variant_id: string
  title: string
  sku: string | null
  options: string[]
  shared: boolean
  conditional: boolean
}

export async function usdPrices(db: Connection, ids: string[]) {
  const {rows} = await db.query<Price & {product_id:string}>(`SELECT v.product_id,v.id AS variant_id,v.sku,v.title,
      ARRAY(SELECT val.value FROM product_variant_option vo
        JOIN product_option_value val ON val.id=vo.option_value_id AND val.deleted_at IS NULL
        WHERE vo.variant_id=v.id ORDER BY val.id) AS options,
      p.id,p.amount,
      EXISTS(SELECT 1 FROM product_variant_price_set other WHERE other.price_set_id=l.price_set_id
        AND other.variant_id<>v.id AND other.deleted_at IS NULL) AS shared,
      (p.price_list_id IS NOT NULL OR coalesce(p.rules_count,0)<>0 OR p.min_quantity IS NOT NULL
        OR p.max_quantity IS NOT NULL OR EXISTS(SELECT 1 FROM price_rule r
          WHERE r.price_id=p.id AND r.deleted_at IS NULL)) AS conditional
    FROM product_variant v JOIN product_variant_price_set l ON l.variant_id=v.id AND l.deleted_at IS NULL
    JOIN price_set ps ON ps.id=l.price_set_id AND ps.deleted_at IS NULL
    JOIN price p ON p.price_set_id=ps.id AND p.deleted_at IS NULL AND p.currency_code='usd'
    WHERE v.deleted_at IS NULL AND v.product_id=ANY($1::text[]) ORDER BY v.id,p.id`,[ids])
  const byProduct = new Map<string,Price[]>()
  for (const {product_id,...price} of rows) {
    const list = byProduct.get(product_id) ?? []
    list.push(price)
    byProduct.set(product_id,list)
  }
  return byProduct
}

export function quotePricing(prices: Price[]) {
  const deposits = new Set<number>()
  const totals = new Set<number>()
  let hasNoDepositLabel = false
  for (const price of prices) {
    if (price.shared || price.conditional) return {review:'shared_or_conditional_price'} as const
    // Medusa 2.23.2 stores USD major units. Never round away sub-cent precision.
    const amount = Number(price.amount)
    const cents = Math.round(amount * 100)
    if (!Number.isSafeInteger(cents) || cents <= 0 || cents > MAX_ORDER_CENTS || cents/100 !== amount)
      return {review:'invalid_amount'} as const
    const labels = [price.title,price.sku ?? '',...price.options]
    // Underscores also delimit words in imported SKUs. An explicit "No Deposit"
    // takes precedence over both substring matching and the low-price fallback.
    const negated = labels.some(value=>/(?:^|[\W_])(?:no|without|non)[\s_-]+deposit(?:$|[\W_])/i.test(value))
    hasNoDepositLabel ||= negated
    if (!negated && labels.some(value=>/deposit/i.test(value))) deposits.add(cents)
    else totals.add(cents)
  }
  if (deposits.size > 1) return {review:'multiple_deposits'} as const
  let [deposit] = deposits
  if (!deposit && totals.size === 1 && [...totals][0] <= 10000 && !hasNoDepositLabel) {
    [deposit] = totals
    totals.clear()
  }
  if (deposit && Math.min(...totals) < deposit) return {review:'total_below_deposit'} as const
  return {spec:{
    pricing_mode:'custom_quote', currency_code:'usd', self_serve_deposit_enabled:!!deposit,
    deposit_cents:deposit ?? null, estimated_price_note:null,
    estimated_total_min_cents:totals.size ? Math.min(...totals) : null,
    estimated_total_max_cents:totals.size ? Math.max(...totals) : null,
  }} as const
}

type Services = {
  db: Connection
  productService: Pick<IProductModuleService,'createProductCategories'|'updateProductCategories'|'updateProducts'>
  pricing: Pick<IPricingModuleService,'removePrices'>
  customization: Pick<CustomizationService,'listProductSpecsByProductIds'|'migrateStandardProductSpec'|'getProductSpecByProductId'>
  apply?: boolean
}

export async function consolidateCustomCategories({db,productService,pricing,customization,apply=false}: Services) {
  const {rows} = await db.query<Category>(`SELECT id,handle,parent_category_id,is_active,is_internal
    FROM product_category WHERE deleted_at IS NULL ORDER BY handle`)
  const {byId,byHandle,root,source,custom,plan} = customTaxonomy(rows)
  const candidates = [...source.keys(),...custom]
  const selected = await products(db,candidates)
  const plans = selected.map(p=>({p,...plan(p)}))
  const create = [...new Set(plans.flatMap(item=>item.add))].filter(h=>!byHandle.has(h))
  const eligible = plans.filter(item=>!item.stock).map(item=>item.p.id)
  const specs = await customization.listProductSpecsByProductIds(eligible)
  const prices = await usdPrices(db,eligible)
  const counts = {created_categories:0,updated_products:0,deactivated_categories:0,written_specs:0,removed_prices:0}
  if (apply) for (const handle of create) {
    const name = handle.split('-').map(word=>word.charAt(0).toUpperCase()+word.slice(1)).join(' ')
    // Plans list parents before children. Only explicitly mapped paths can be missing.
    const parent = byHandle.get(targetParents.get(handle) ?? root.handle)!
    const category = await productService.createProductCategories({handle,name,parent_category_id:parent.id,is_active:true})
    byHandle.set(handle,category)
    custom.add(category.id)
    counts.created_categories++
  }

  const items = plans.map(({p,stock,remove,keep,add})=>{
    const native = prices.get(p.id) ?? []
    const current = specs.get(p.id)
    const {spec,review} = quotePricing(native)
    // A failed removal can only resume for the exact same source IDs, amounts and roles.
    const input = spec && {product_id:p.id,...spec,updated_by:'migration:custom-taxonomy:'+sha256(JSON.stringify(native))}
    const matches = (saved?: CustomProductPricingSpec | null) => {
      if (!saved) return false
      const {updated_at,...fields} = saved
      return isDeepStrictEqual(fields,input)
    }
    let action = 'write_quote'
    if (stock) action = 'protect_ready_to_ship'
    else if (current?.pricing_mode === 'custom_quote') action = native.length && matches(current) ? 'resume_removal' : 'preserve_quote'
    else if (review) action = 'review'
    const report = {product_id:p.id,handle:p.handle,category_handles:p.category_ids.map(id=>byId.get(id)?.handle ?? id),
      remove:remove.map(id=>byId.get(id)!.handle),add,action,
      review:action === 'review' ? review : undefined, pricing:stock || action === 'preserve_quote' ? undefined : spec,
      prices:native.map(({id,variant_id,amount})=>({id,variant_id,amount}))}
    return {p,keep,report,input,native,matches}
  })

  if (apply) for (const {p,keep,report,input,native,matches} of items) {
    const migrate = report.action === 'write_quote' || report.action === 'resume_removal'
    if (!report.remove.length && !migrate) continue
    const [live] = await products(db,candidates,p.id)
    if (!isDeepStrictEqual(live,p)) throw new Error('Membership changed for '+p.id)
    const category_ids = [...keep,...report.add.map(handle=>byHandle.get(handle)!.id)]
    if (report.remove.length) {
      await productService.updateProducts(p.id,{category_ids})
      counts.updated_products++
    }
    if (!migrate || !input) continue
    const verifySource = async()=>{
      const [current] = await products(db,[...custom],p.id)
      if (!current?.is_high_custom || current.ready ||
          !isDeepStrictEqual(new Set(current.category_ids),new Set(category_ids)) ||
          !isDeepStrictEqual((await usdPrices(db,[p.id])).get(p.id) ?? [],native))
        throw new Error('Custom membership or USD prices changed for '+p.id)
    }
    await verifySource()
    if (report.action === 'write_quote') {
      if (!await customization.migrateStandardProductSpec(input)) throw new Error('Quote changed for '+p.id)
      counts.written_specs++
    }
    if (native.length) {
      if (!matches(await customization.getProductSpecByProductId(p.id))) throw new Error('Quote changed for '+p.id)
      await verifySource()
      await pricing.removePrices(native.map(price=>price.id))
      counts.removed_prices += native.length
    }
  }

  // A concurrent new assignment must never be hidden by retirement.
  const deactivate = [...source.keys()].map(id=>byId.get(id)!.handle)
  if (apply && source.size) {
    if ((await products(db,[...source.keys()])).length) throw new Error('Legacy categories still have products')
    for (const id of source.keys()) {
      await productService.updateProductCategories(id,{is_active:false})
      counts.deactivated_categories++
    }
  }
  const summary = {
    candidates:items.length,
    protected:items.filter(i=>i.report.action === 'protect_ready_to_ship').length,
    review:items.filter(i=>i.report.action === 'review').length,
    planned_specs:items.filter(i=>i.report.action === 'write_quote').length,
    planned_price_removals:items.reduce((n,i)=>n+(
      ['write_quote','resume_removal'].includes(i.report.action) ? i.native.length : 0),0),
  }
  return {mode:apply ? 'apply' : 'dry-run',summary,counts,create,deactivate,items:items.map(item=>item.report)}
}

export default async function consolidate({container,args}: ExecArgs) {
  const separator = process.argv.indexOf('--')
  const options = consolidationOptions(separator < 0 ? args : process.argv.slice(separator+1))
  const report = await consolidateCustomCategories({
    db:database(process.env.DATABASE_URL!), apply:options.apply,
    productService:container.resolve(Modules.PRODUCT), pricing:container.resolve(Modules.PRICING),
    customization:container.resolve<CustomizationService>(CUSTOMIZATION_MODULE),
  })
  const json = JSON.stringify(report,null,2)
  if (options.reportJson) await writeFile(options.reportJson,json+'\n',{mode:0o600})
  console.log(json)
}
