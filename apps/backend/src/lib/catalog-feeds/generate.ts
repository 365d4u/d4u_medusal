import { createHash } from 'node:crypto'
import type { MedusaContainer } from '@medusajs/framework/types'
import type { CatalogFeedAuditItem, CatalogFeedSampleItem } from '../../shared/contracts'
import type { FeedVariant } from '../catalog-feed'
import { storefrontChannel } from '../catalog-cli/reads'
import { managementDb } from '../store-management'
import { catalogVariantBatch } from '../storefront-catalog'
import { feedHeaders, feedPageSize } from '../storefront-catalog-feed'
import { catalogRegion } from '../storefront-catalog-reads'
import { feedOrigin, project, type Projection } from './project'

function escapeXml(text:string) {
  return text.replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;')
    .replaceAll('"','&quot;').replaceAll("'",'&apos;')
}
const field = (key:string,value:string) => '<g:'+key+'>'+escapeXml(value)+'</g:'+key+'>'
// Explicit public field allowlist, including when the admin sample evolves.
const fields = [
  'id','item_group_id','title','description','link','image_link','availability','price','sale_price',
  'brand','condition','identifier_exists','google_product_category','product_type','size','color','material',
  'custom_label_0','custom_label_1','custom_label_2','custom_label_3','custom_label_4',
] as const

function itemXml(item:CatalogFeedSampleItem) {
  return '<item>'+fields.map(k=>item[k] ? field(k,item[k]) : '').join('')+
    item.additional_image_links.map(url=>field('additional_image_link',url)).join('')+
    '<g:shipping>'+field('country',item.shipping.country)+field('price',item.shipping.price)+'</g:shipping></item>'
}

export const sampleLimit = 100
export class Catalog {
  private items:CatalogFeedSampleItem[] = []
  private excluded:CatalogFeedAuditItem[] = []
  private bytes = 0
  constructor(private includeCustom:boolean) {}

  add(row:Projection) {
    const exclusion = row.custom && !this.includeCustom ? row.quoteExclusion : row.exclusion
    if (exclusion) {
      this.excluded.push(exclusion)
      return
    }
    for (const item of row.items) {
      this.bytes += Buffer.byteLength(JSON.stringify(item))
      if (this.items.length>=10000 || this.bytes>48*1024*1024) throw Error('Catalog feed capacity exceeded')
      this.items.push(item)
    }
  }

  finish(now:number) {
    const items = this.items.sort((a,b)=>a.id<b.id ? -1 : a.id>b.id ? 1 : 0)
    if (items.some((item,i)=>i && item.id===items[i-1].id)) throw Error('Duplicate catalog item')
    const products = [...new Map(items.map(item=>[item.item_group_id,item])).values()]
    const rate = (predicate:(item:CatalogFeedSampleItem)=>boolean) =>
      products.length ? products.filter(predicate).length/products.length : 0
    const exclusion_breakdown:Record<string,number> = {}
    for (const {reason} of this.excluded) exclusion_breakdown[reason] = (exclusion_breakdown[reason] ?? 0)+1
    const xml = '<?xml version="1.0" encoding="UTF-8"?>\n<rss version="2.0" xmlns:g="http://base.google.com/ns/1.0">'+
      '<channel><title>365D4U Jewelry</title><link>'+escapeXml(feedOrigin())+'</link><description>365D4U Jewelry Catalog</description>\n'+
      items.map(itemXml).join('\n')+'\n</channel></rss>'
    return {
      xml, sample:items.slice(0,sampleLimit), excluded:this.excluded,
      stats:{generated_at:new Date(now).toISOString(),etag:'"'+createHash('sha256').update(xml).digest('hex').slice(0,16)+'"',
        item_count:items.length,product_count:products.length,excluded_count:this.excluded.length,exclusion_breakdown},
      health:{image_rate:rate(i=>!!i.image_link),multi_image_rate:rate(i=>!!i.additional_image_links.length),
        category_coverage:rate(i=>i.custom_label_1!=='uncategorized'),sale_count:items.filter(i=>i.sale_price).length},
    }
  }
}
export type Snapshot = ReturnType<Catalog['finish']>

// Price all five feeds with a single paged pass over the storefront channel.
// Never retain the raw metadata or variants after projecting each page.
export async function generate(scope:MedusaContainer) {
  const db = managementDb()
  const now = Date.now()
  const [{id},region,pins] = await Promise.all([storefrontChannel(scope),catalogRegion(db),
    db.query<{id:string}>(`SELECT DISTINCT item->>'product_id' AS id FROM d4u_high_custom_pin_placement,
      jsonb_array_elements(live_items_json) item WHERE item->>'kind'='product'`)])
  if (!region || region.currency_code!=='usd') throw Error('Missing USD storefront region')
  const pinned = new Set(pins.rows.map(row=>row.id))
  const standard = new Catalog(false), extended = new Catalog(true)
  let after = ''
  for (;;) {
    const page = await feedHeaders(db,[id],after,true)
    const publicRows = page.filter(p=>p.status==='published' && p.channel_ids.length)
    const batch = publicRows.length ? await catalogVariantBatch(scope,db,publicRows,[id],region,'feed') : undefined
    const variants = new Map<string,FeedVariant[]>()
    // Include rejected rows only to distinguish deposit-only products from missing prices.
    // calculatePrices attaches amounts to eligible rows in place.
    for (const v of batch?.rows ?? []) {
      const list = variants.get(v.product_id) ?? []
      list.push(v)
      variants.set(v.product_id,list)
    }
    for (const p of page) {
      const row = project(p,variants.get(p.id) ?? [],now,batch?.stock,batch?.holds.filter(h=>h.product_id===p.id),pinned.has(p.id))
      standard.add(row)
      extended.add(row)
    }
    if (page.length<feedPageSize) break
    after = page[page.length-1].id
  }
  return {standard:standard.finish(now),extended:extended.finish(now)}
}
