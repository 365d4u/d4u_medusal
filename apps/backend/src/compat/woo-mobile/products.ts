import { importedStockAvailable } from '../../lib/storefront-pricing'
import { createHash } from 'node:crypto'
import { getVariantAvailability, QueryContext } from '@medusajs/framework/utils'
import { database } from '../../modules/payment-shared/security'
import { localDate, money, positiveId, wooError, wpDate } from '../../lib/woocommerce-contract'

/** Woo product IDs are numeric. Preserve migrated WordPress IDs and reserve a
 * separate exact-in-JavaScript range for products created in Medusa. */
export function wooProductIdSql(alias: string) {
  if (!/^[a-z_][a-z0-9_]*$/i.test(alias)) throw new Error('Invalid SQL product alias.')
  const mapped = (value: string) => `CASE WHEN (${value}) ~ '^[1-9][0-9]{0,14}$'
    THEN CASE WHEN (${value})::bigint < 281474976710656 THEN (${value})::bigint END END`
  return `COALESCE(${mapped(`${alias}.metadata->>'legacy_id'`)},${mapped(`${alias}.metadata#>>'{legacy,id}'`)},
    281474976710656 + (('x' || substr(md5(${alias}.id),1,12))::bit(48)::bigint))`
}

function displayId(id: string, legacy?: unknown) {
  const base = 2 ** 48
  if (positiveId(legacy) && Number(legacy) < base) return Number(legacy)
  return base + parseInt(createHash('md5').update(id).digest('hex').slice(0,12),16)
}

function productDto(product:any, id:number, inventory:Record<string,{availability:number | null}>, origin:string) {
  const variants:any[] = product.variants || []
  const variable = product.metadata?.legacy?.type === 'variable' || variants.length > 1
  const priceOf = (v:any) => v.calculated_price?.calculated_amount
  const priced = variants.filter(v => priceOf(v) != null && Number.isFinite(Number(priceOf(v))))
  const cheapest = priced.reduce((best:any,v)=>!best || Number(priceOf(v)) < Number(priceOf(best)) ? v : best, null)
  const price = cheapest ? money(priceOf(cheapest)) : ''
  const regular = cheapest ? money(cheapest.calculated_price.original_amount ?? priceOf(cheapest)) : ''
  const available = (v:any) => importedStockAvailable(v) && (!v.manage_inventory || (inventory[v.id]?.availability || 0) > 0)
  const inStock = variants.some(available)
  const backorder = variants.some(v=>v.allow_backorder)
  const images:any[] = [...(product.images || [])].sort((a,b)=>a.rank-b.rank)
  if (product.thumbnail && !images.some(i=>i.url===product.thumbnail)) images.unshift({id:product.id+'-thumbnail',url:product.thumbnail})
  else if (product.thumbnail) images.sort((a,b)=>Number(b.url===product.thumbnail)-Number(a.url===product.thumbnail))
  const zone=process.env.WOO_COMPAT_TIMEZONE || 'UTC'
  const dimension=(n:unknown)=>n == null ? '' : String(n)
  return {
    id, name:product.title, slug:product.handle, permalink:origin+'/product/'+encodeURIComponent(product.handle)+'/',
    date_created:localDate(product.created_at,zone), date_created_gmt:wpDate(product.created_at),
    date_modified:localDate(product.updated_at,zone), date_modified_gmt:wpDate(product.updated_at),
    type:variable?'variable':'simple', status:'publish', featured:false, catalog_visibility:'visible',
    description:product.description||'', short_description:product.subtitle||'', sku:variable?'':variants[0]?.sku||'',
    price, regular_price:regular, sale_price:price && Number(price)<Number(regular)?price:'', on_sale:!!price && Number(price)<Number(regular),
    purchasable:priced.some(v=>available(v)||v.allow_backorder), virtual:false, downloadable:false, downloads:[], download_limit:-1,
    download_expiry:-1, button_text:'', tax_status:'taxable', tax_class:'', manage_stock:!variable && !!variants[0]?.manage_inventory,
    stock_quantity:!variable && variants[0]?.manage_inventory ? inventory[variants[0].id]?.availability ?? 0 : null,
    stock_status:inStock?'instock':backorder?'onbackorder':'outofstock', backorders:backorder?'yes':'no',
    backorders_allowed:backorder, backordered:!inStock && backorder, sold_individually:false,
    dimensions:{length:dimension(product.length),width:dimension(product.width),height:dimension(product.height)}, weight:dimension(product.weight),
    shipping_required:true, shipping_taxable:true, shipping_class:'', shipping_class_id:0, reviews_allowed:true,
    rating_count:0, average_rating:'', parent_id:0, menu_order:0,
    variations:variable?variants.map(v=>displayId(v.id,v.metadata?.legacy_id)):[],
    images:images.map(i=>({id:displayId(i.id),src:i.url,name:product.title,alt:product.title})),
  }
}

const productFields = ['id','title','handle','subtitle','description','metadata','weight','height','width','length',
  'thumbnail','created_at','updated_at','images.id','images.url','images.rank','variants.id','variants.sku','variants.metadata',
  'variants.manage_inventory','variants.allow_backorder','variants.calculated_price.*']

export async function listWooMobileProducts(scope:any, query:Record<string,unknown>, origin:string,
  pool:any=database(process.env.DATABASE_URL!)) {
  const ids = query.include===undefined || query.include==='' ? [] : String(query.include).split(',').map(s=>s.trim())
  if (ids.length>1000 || ids.some(id=>!positiveId(id))) throw wooError('rest_invalid_param','Invalid product IDs.')
  const numeric = (field:string, fallback:number, max:number) => {
    const raw=query[field]??fallback
    if (!/^\d+$/.test(String(raw)) || Number(raw)<1 || Number(raw)>max) throw wooError('rest_invalid_param','Invalid product pagination.')
    return Number(raw)
  }
  const page=numeric('page',1,10000000), size=numeric('per_page',10,100)
  if (query.search !== undefined && typeof query.search !== 'string') throw wooError('rest_invalid_param','Invalid product search.')
  const name=typeof query.search==='string'?query.search.trim():''
  if(name.length>512 || name.includes('\0'))throw wooError('rest_invalid_param','Invalid product search.')
  const rows=(await pool.query(`WITH mapped AS (
      SELECT id,title,${wooProductIdSql('p')} AS woo_id FROM product p WHERE p.deleted_at IS NULL AND p.status='published'
    ), matches AS MATERIALIZED (
      SELECT id,title,woo_id,count(*) OVER (PARTITION BY woo_id) AS copies FROM mapped
      WHERE (cardinality($1::bigint[])=0 OR woo_id=ANY($1::bigint[])) AND ($2='' OR strpos(lower(title),lower($2))>0)
    ) SELECT selected.*,totals.total FROM (SELECT count(*) AS total FROM matches) totals
      LEFT JOIN LATERAL (SELECT * FROM matches ORDER BY array_position($1::bigint[],woo_id),title,id LIMIT $3 OFFSET $4) selected ON true
      ORDER BY array_position($1::bigint[],woo_id),title,id`,[ids,name,size,(page-1)*size])).rows
  const total=Number(rows[0].total)
  const selected=rows.filter((r:any)=>r.id)
  if(selected.some((r:any)=>Number(r.copies)>1))throw wooError('woocommerce_product_id_conflict','Duplicate product number.',409)
  if(!selected.length) return {products:[],total,pages:Math.ceil(total/size)}
  const config=(await pool.query("SELECT payload FROM d4u_content_record WHERE key='store' AND deleted_at IS NULL")).rows[0]?.payload
  if(!config?.region_id || !config?.sales_channel_id)throw wooError('woocommerce_not_ready','Store catalog configuration is unavailable.',503)
  const graph=scope.resolve('query')
  const {data}=await graph.graph({entity:'product',fields:productFields,filters:{id:selected.map((r:any)=>r.id),status:'published'},
    pagination:{take:selected.length},
    context:{variants:{calculated_price:QueryContext({currency_code:'usd',region_id:config.region_id})}}})
  const managed=data.flatMap((p:any)=>(p.variants||[]).filter((v:any)=>v.manage_inventory).map((v:any)=>v.id))
  const inventory=managed.length?await getVariantAvailability(graph,{variant_ids:managed,sales_channel_id:config.sales_channel_id}):{}
  const byId=new Map<string,any>(data.map((p:any)=>[p.id,p]))
  const products=selected.flatMap((r:any)=>byId.has(r.id)?[productDto(byId.get(r.id),Number(r.woo_id),inventory,origin)]:[])
  return {products,total,pages:Math.ceil(total/size)}
}
