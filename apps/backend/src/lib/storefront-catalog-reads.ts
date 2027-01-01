import type { Connection } from '../modules/customization/store'
import { publicProductSql } from './generic-custom-product'
import type { Pool } from 'pg'
import type { CatalogProductsQuery, CatalogRegion } from '../shared/contracts'
import { highCustomTree } from './storefront-categories'

export async function catalogRegion(db: Connection, id?: string) {
  const {rows:[region]} = await db.query<CatalogRegion>(`SELECT r.id,r.name,r.currency_code,ARRAY(
    SELECT jsonb_build_object('iso_2',c.iso_2,'display_name',c.display_name) FROM region_country c
    WHERE c.region_id=r.id AND c.deleted_at IS NULL ORDER BY c.iso_2
  ) AS countries FROM region r WHERE r.deleted_at IS NULL AND
    (CASE WHEN $1::text IS NULL THEN r.currency_code='usd' ELSE r.id=$1 END) ORDER BY r.created_at,r.id LIMIT 1`,[id ?? null])
  return region
}

export async function allowedSalesChannels(db: Pool, channels: string[]) {
  const {rows} = await db.query<{id:string}>(`SELECT id FROM sales_channel
    WHERE id=ANY($1::text[]) AND deleted_at IS NULL AND NOT is_disabled ORDER BY created_at,id`,[channels])
  return rows.map(row=>row.id)
}

// Imported product metadata also contains descriptions, galleries and entire
// legacy variant arrays. Share the card projection across listing and detail.
const cardColumns = `p.id,p.title,p.subtitle,p.handle,p.thumbnail,p.created_at,visible.channel_ids,
    jsonb_build_object('is_ready_to_ship',m.is_ready_to_ship,'requires_quote',m.requires_quote,
      'menu_order',m.menu_order,'total_sales',m.total_sales,
      'catalog_cover_video_width',p.metadata->'catalog_cover_video_width','catalog_cover_video_height',p.metadata->'catalog_cover_video_height',
      'image_width',p.metadata->'image_width','image_height',p.metadata->'image_height',
      'video',m.video,'video_width',m.video_width,'video_height',m.video_height,
      'legacy',to_jsonb(l) || jsonb_build_object('gallery_images',CASE WHEN jsonb_typeof(m.legacy->'gallery_images')='array'
        THEN jsonb_path_query_array(m.legacy->'gallery_images','$[*] ? (@.type == "video" || @.url == $thumb)',
          jsonb_build_object('thumb',p.thumbnail)) END)) AS metadata,
    categories.has_native_categories,coalesce(categories.handles,'{}') AS category_handles,coalesce(categories.is_high_custom,false) AS is_high_custom`

const cardMetadata = `LEFT JOIN LATERAL jsonb_to_record(CASE WHEN jsonb_typeof(p.metadata)='object' THEN p.metadata END) m(legacy jsonb,is_ready_to_ship jsonb,
      requires_quote jsonb,menu_order jsonb,total_sales jsonb,video jsonb,video_width jsonb,video_height jsonb) ON true
    LEFT JOIN LATERAL jsonb_to_record(CASE WHEN jsonb_typeof(m.legacy)='object' THEN m.legacy END) l(id jsonb,sort jsonb,total_sales jsonb,favorites_count jsonb,
      is_ready_to_ship jsonb,category_slugs jsonb,seckill jsonb,sale_price_list_id jsonb,video jsonb,video_width jsonb,video_height jsonb) ON true`

// Internal selectors only. Walk public descendants from high-custom, including
// products assigned to leaves below the requested capsule.
export type HighCustomSelection = { category:string | null; ids:string[]; handles:string[]; includePinScopes?:boolean }

function headerQuery(channels:string[],input:CatalogProductsQuery,pins?:HighCustomSelection,candidates=false) {
  const args = [channels,pins ? pins.category ?? 'high-custom' : input.category_id ?? null,
    input.collection_id ?? null,input.legacy_collection ?? null,input.tag ?? null,input.q ?? null,candidates ? null : pins?.ids ?? input.ids ?? null]
  const selection = pins && !candidates ? `p.handle=ANY($${args.push(pins.handles)}::text[])` : '$7::text[] IS NULL'
  const exclude = input.exclude_product_ids?.length
    ? `AND p.id <> ALL($${args.push(input.exclude_product_ids)}::text[])` : ''
  // Only the Store aggregate needs the first public child on each path.
  const scopes = pins?.includePinScopes
  const subtree = pins ? `public_custom(id,matched${scopes ? ',pin_scope' : ''}) AS (
    SELECT id,handle=$2${scopes ? ',NULL::text' : ''} FROM product_category
      WHERE handle='high-custom' AND deleted_at IS NULL AND is_active AND NOT is_internal
    UNION SELECT c.id,s.matched OR c.handle=$2${scopes ? ',coalesce(s.pin_scope,c.handle::text)' : ''}
      FROM product_category c JOIN public_custom s ON c.parent_category_id=s.id
      WHERE c.deleted_at IS NULL AND c.is_active AND NOT c.is_internal
  ), subtree AS (SELECT id FROM public_custom WHERE matched)` : `subtree(id) AS (
    SELECT id FROM product_category WHERE id=$2 AND deleted_at IS NULL AND is_active AND NOT is_internal
    UNION SELECT c.id FROM product_category c JOIN subtree s ON c.parent_category_id=s.id
      WHERE c.deleted_at IS NULL AND c.is_active AND NOT c.is_internal
  )`
  const sql = `WITH RECURSIVE ${highCustomTree}, ${subtree}, visible AS (
    SELECT sc.product_id,array_agg(c.id ORDER BY c.created_at,c.id) AS channel_ids FROM product_sales_channel sc JOIN sales_channel c ON c.id=sc.sales_channel_id
    WHERE sc.sales_channel_id=ANY($1::text[]) AND sc.deleted_at IS NULL AND c.deleted_at IS NULL AND NOT c.is_disabled
    GROUP BY sc.product_id
  )
  SELECT ${cardColumns},visible.channel_ids[1] AS sales_channel_id,
    ${scopes ? `ARRAY(SELECT DISTINCT s.pin_scope FROM product_category_product pc JOIN public_custom s
      ON s.id=pc.product_category_id WHERE pc.product_id=p.id AND s.pin_scope IS NOT NULL) AS pin_scopes,` : ''}
    p.metadata->'catalog_cover_video' AS catalog_cover_video${candidates ? ',p.updated_at' : ''}
  FROM visible JOIN product p ON p.id=visible.product_id
    LEFT JOIN LATERAL (SELECT array_agg(c.handle) FILTER (WHERE c.is_active AND NOT c.is_internal) AS handles,
      bool_or(c.is_active) AS has_native_categories,bool_or(c.id IN (SELECT id FROM high_custom)) AS is_high_custom FROM product_category_product pc
      JOIN product_category c ON c.id=pc.product_category_id WHERE pc.product_id=p.id AND c.deleted_at IS NULL) categories ON true
    ${cardMetadata}
  WHERE ${publicProductSql}
    AND (${selection} OR p.id=ANY($7::text[]))
    ${exclude}
    AND ($2::text IS NULL OR EXISTS (SELECT 1 FROM product_category_product pc JOIN subtree s
      ON s.id=pc.product_category_id WHERE pc.product_id=p.id))
    AND ($3::text IS NULL OR p.collection_id=$3)
    AND ($4::text IS NULL OR $4 IN (SELECT jsonb_array_elements_text(nullif(m.legacy->'brand_ids','null'))
      UNION ALL SELECT jsonb_array_elements_text(nullif(m.legacy->'brand_slugs','null'))))
    AND ($5::text IS NULL OR m.legacy->'tag_slugs' ? $5 OR EXISTS (
      SELECT 1 FROM product_tags pt JOIN product_tag t ON t.id=pt.product_tag_id
      WHERE pt.product_id=p.id AND t.deleted_at IS NULL AND (t.id=$5 OR t.value=$5)))
    AND ($6::text IS NULL OR strpos(lower(p.title),lower($6))>0 OR strpos(lower(${candidates ? 'p.handle' : 'p.description'}),lower($6))>0
      OR p.id IN (SELECT v.product_id FROM product_variant v
        WHERE v.deleted_at IS NULL AND strpos(lower(v.sku),lower($6))>0))`
  return {sql,args}
}

export async function productHeaders(db: Pick<Pool,'query'>, channels: string[], input: CatalogProductsQuery, pins?: HighCustomSelection) {
  const {sql,args} = headerQuery(channels,input,pins)
  return (await db.query(sql,args)).rows
}

// Same effective channel, publication rule and recursive subtree as pin validation.
// Count before slicing so an offset beyond the last page still reports the total.
export async function pinCandidatePage(db:Pick<Pool,'query'>,channels:string[],category:string|null,input:CatalogProductsQuery) {
  const {sql,args} = headerQuery(channels,input,{category,ids:[],handles:[]},true)
  const {rows:[result]} = await db.query(`WITH eligible AS (${sql}), page AS (
    SELECT * FROM eligible ORDER BY updated_at DESC,id LIMIT $8 OFFSET $9
  ), cards AS (
    SELECT page.*,spec.deposit_cents,
      (SELECT sku FROM product_variant v WHERE v.product_id=page.id AND v.deleted_at IS NULL
        AND v.sku IS NOT NULL ORDER BY v.variant_rank,v.id LIMIT 1) AS sku_preview
    FROM page LEFT JOIN d4u_custom_product_spec spec ON spec.product_id=page.id AND spec.deleted_at IS NULL
  ) SELECT (SELECT count(*)::int FROM eligible) AS total,
    coalesce(json_agg(cards ORDER BY updated_at DESC,id),'[]') AS items FROM cards`,[...args,input.limit,input.offset])
  return result
}

// Start at the unique live handle. The lateral aggregates only visit this
// product's channels and categories. Walk active parents (including internal
// nodes) to detect high-custom, using UNION to terminate on imported cycles.
export async function productDetail(db: Pool, channels: string[], handle: string, preferred?: string) {
  const {rows:[product]} = await db.query(`SELECT ${cardColumns},
    stat.historical_offset::bigint + stat.wishlist_count + stat.guest_count AS favorites_count,
    CASE WHEN $3::text=ANY(visible.channel_ids) THEN $3 END AS preferred_channel_id,
    CASE WHEN $3::text=ANY(visible.channel_ids) THEN $3 ELSE visible.channel_ids[1] END AS sales_channel_id,
    p.description,coalesce(p.metadata->>'specifications',p.metadata#>>'{legacy,specifications}') AS specifications,
    p.metadata#>'{legacy,gallery_images}' AS gallery,p.metadata#>>'{legacy,image}' AS legacy_image,
    p.metadata#>>'{legacy,video}' AS video,
    p.metadata->'catalog_cover_video' AS catalog_cover_video,
    ARRAY(SELECT i.url FROM image i WHERE i.product_id=p.id AND i.deleted_at IS NULL ORDER BY i.rank,i.id) AS images,
    ARRAY(SELECT jsonb_build_object('id',o.id,'title',o.title,'values',ARRAY(
      SELECT DISTINCT val.value FROM product_variant v JOIN product_variant_option vo ON vo.variant_id=v.id
      JOIN product_option_value val ON val.id=vo.option_value_id AND val.deleted_at IS NULL
      WHERE v.product_id=p.id AND v.deleted_at IS NULL AND val.option_id=o.id ORDER BY val.value))
      FROM product_product_option po JOIN product_option o ON o.id=po.product_option_id AND o.deleted_at IS NULL
      WHERE po.product_id=p.id AND po.deleted_at IS NULL ORDER BY po.created_at,o.id) AS options,
    categories.items AS categories,
    ARRAY(SELECT jsonb_build_object('id',t.id,'value',t.value) FROM product_tags pt JOIN product_tag t ON t.id=pt.product_tag_id
      WHERE pt.product_id=p.id AND t.deleted_at IS NULL ORDER BY t.value,t.id) AS tags
  FROM (SELECT id,title,subtitle,handle,thumbnail,created_at,description,metadata FROM product p
    WHERE handle=$2 AND ${publicProductSql} LIMIT 1) p
  LEFT JOIN d4u_product_favorite_stat stat ON stat.product_id=p.id
  JOIN LATERAL (
    SELECT array_agg(c.id ORDER BY c.created_at,c.id) AS channel_ids
    FROM product_sales_channel sc JOIN sales_channel c ON c.id=sc.sales_channel_id
    WHERE sc.product_id=p.id AND sc.sales_channel_id=ANY($1::text[])
      AND sc.deleted_at IS NULL AND c.deleted_at IS NULL AND NOT c.is_disabled
  ) visible ON visible.channel_ids IS NOT NULL
  CROSS JOIN LATERAL (
    WITH RECURSIVE direct AS (
      SELECT c.id,c.parent_category_id,c.handle,c.name,c.rank,c.is_internal FROM product_category_product pc
      JOIN product_category c ON c.id=pc.product_category_id
      WHERE pc.product_id=p.id AND c.deleted_at IS NULL AND c.is_active
    ), ancestors AS (
      SELECT id,parent_category_id,handle FROM direct
      UNION SELECT c.id,c.parent_category_id,c.handle FROM product_category c JOIN ancestors a ON c.id=a.parent_category_id
      WHERE c.deleted_at IS NULL AND c.is_active
    )
    SELECT EXISTS(SELECT 1 FROM direct) AS has_native_categories, EXISTS(SELECT 1 FROM ancestors WHERE handle='high-custom') AS is_high_custom,
      array_agg(handle) AS handles,
      ARRAY(SELECT jsonb_build_object('id',id,'name',name,'handle',handle) FROM direct WHERE NOT is_internal ORDER BY rank,id) AS items
    FROM direct WHERE NOT is_internal
  ) categories
  ${cardMetadata}`,[channels,handle,preferred ?? null])
  return product
}

export async function variantCampaigns(db: Pool, productIds: string[]) {
  if (!productIds.length) return []
  const { rows } = await db.query(`SELECT DISTINCT product_id,sale FROM (
    SELECT product_id,coalesce(nullif(metadata#>'{catalog_pricing,sale}','null'),metadata->'sale') AS sale
    FROM product_variant WHERE product_id=ANY($1::text[]) AND deleted_at IS NULL
  ) v WHERE sale ? 'enabled'`,[productIds])
  return rows
}

// A calculated SKU amount is drawn from its native currency prices. Include
// every list/rule/quantity tier here, even inapplicable ones: these extrema
// can disqualify a product from a page, but cannot determine its actual price.
export async function priceBounds(db: Pool, ids: string[], currency: string, descending: boolean) {
  const aggregate = descending ? 'max' : 'min'
  const {rows} = await db.query(`SELECT v.product_id,${aggregate}(p.amount) AS amount
    FROM product_variant v JOIN product_variant_price_set link ON link.variant_id=v.id AND link.deleted_at IS NULL
    JOIN price p ON p.price_set_id=link.price_set_id
    WHERE v.product_id=ANY($1::text[]) AND v.deleted_at IS NULL AND p.deleted_at IS NULL
      AND p.currency_code=$2 AND p.amount>=0 AND p.amount<'Infinity'::numeric
      AND coalesce(v.title,'') !~* '(^|/)[ ]*(first[ -])?deposit[ ]*(/|$)'
    GROUP BY v.product_id`,[ids,currency.toLowerCase()])
  return new Map<string,number>(rows.map(row=>[row.product_id,Number(row.amount)]))
}

const feedFields = `'internal_only',v.metadata->'internal_only','is_generic_fallback',v.metadata->'is_generic_fallback',
      'd4u_generic_custom_product',v.metadata->'d4u_generic_custom_product','product_classification',v.metadata->'product_classification','is_semi',v.metadata->'is_semi',
      'is_semi_custom',v.metadata->'is_semi_custom','pricing_mode',v.metadata->'pricing_mode',
      'semi_full_payment_only',v.metadata->'semi_full_payment_only',
      'semi_deposit',v.metadata->'semi_deposit','legacy',jsonb_build_object(
        'internal_only',v.metadata#>'{legacy,internal_only}','d4u_generic_custom_product',v.metadata#>'{legacy,d4u_generic_custom_product}',
        'is_generic_fallback',v.metadata#>'{legacy,is_generic_fallback}','semi_full_payment_only',v.metadata#>'{legacy,semi_full_payment_only}',
        'is_semi_custom',v.metadata#>'{legacy,is_semi_custom}','requires_quote',v.metadata#>'{legacy,requires_quote}',
        'is_semi',v.metadata#>'{legacy,is_semi}','semi_deposit',v.metadata#>'{legacy,semi_deposit}'),`

export async function productVariants(db: Pool, productIds: string[], projection:'store'|'feed'='store') {
  const { rows } = await db.query(`SELECT v.product_id,v.id,v.title,v.sku,v.allow_backorder,v.manage_inventory,
    jsonb_build_object('requires_quote',m.requires_quote,'is_deposit',m.is_deposit,'source_stock_status',m.source_stock_status,
      ${projection==='feed' ? feedFields : ''}
      'sale',m.sale,'catalog_pricing',to_jsonb(cp)) AS metadata,
    ps.id AS price_set_id, ARRAY(
      SELECT jsonb_build_object('value',val.value,'option_id',val.option_id,'option',jsonb_build_object('title',o.title))
      FROM product_variant_option vo JOIN product_option_value val ON val.id=vo.option_value_id
      LEFT JOIN product_option o ON o.id=val.option_id AND o.deleted_at IS NULL
      WHERE vo.variant_id=v.id AND val.deleted_at IS NULL ${projection==='feed' ? 'ORDER BY val.option_id,val.id' : ''}
    ) AS options
    FROM product_variant v LEFT JOIN product_variant_price_set link ON link.variant_id=v.id AND link.deleted_at IS NULL
    LEFT JOIN price_set ps ON ps.id=link.price_set_id AND ps.deleted_at IS NULL
    LEFT JOIN LATERAL jsonb_to_record(CASE WHEN jsonb_typeof(v.metadata)='object' THEN v.metadata END)
      m(requires_quote jsonb,is_deposit jsonb,source_stock_status text,sale jsonb,catalog_pricing jsonb) ON true
    LEFT JOIN LATERAL jsonb_to_record(CASE WHEN jsonb_typeof(m.catalog_pricing)='object' THEN m.catalog_pricing END)
      cp(title text,options jsonb,sale jsonb) ON true
    WHERE v.product_id=ANY($1::text[]) AND v.deleted_at IS NULL ORDER BY v.variant_rank,v.id`,[productIds])
  return rows
}

// A SKU is deliverable if ONE of its product's PK channels can supply
// EVERY linked inventory item at that link's required quantity. Locations
// within a channel add together; stock from different channels never does.
export async function stockedVariants(db: Pool, variantIds: string[], channels: string[]) {
  if (!variantIds.length) return new Set<string>()
  const { rows } = await db.query(`WITH per_item AS (
    SELECT v.id,sc.sales_channel_id,link.id AS link_id,link.required_quantity,
      coalesce(sum(il.stocked_quantity-il.reserved_quantity) FILTER (WHERE loc.stock_location_id IS NOT NULL),0) AS available
    FROM product_variant v JOIN product_sales_channel sc ON sc.product_id=v.product_id AND sc.deleted_at IS NULL
    JOIN sales_channel c ON c.id=sc.sales_channel_id AND c.deleted_at IS NULL
    JOIN product_variant_inventory_item link ON link.variant_id=v.id AND link.deleted_at IS NULL
    LEFT JOIN inventory_item item ON item.id=link.inventory_item_id AND item.deleted_at IS NULL
    LEFT JOIN inventory_level il ON il.inventory_item_id=item.id AND il.deleted_at IS NULL
    LEFT JOIN sales_channel_stock_location loc ON loc.stock_location_id=il.location_id
      AND loc.sales_channel_id=sc.sales_channel_id AND loc.deleted_at IS NULL
    WHERE v.id=ANY($1::text[]) AND sc.sales_channel_id=ANY($2::text[]) AND v.deleted_at IS NULL
    GROUP BY v.id,sc.sales_channel_id,link.id,link.required_quantity
  ) SELECT id,sales_channel_id FROM per_item GROUP BY id,sales_channel_id
    HAVING bool_and(CASE WHEN required_quantity>0 THEN available>=required_quantity
      WHEN required_quantity<0 THEN available<=required_quantity ELSE available>0 END)`,[variantIds,channels])
  return new Set<string>(rows.map(row=>row.sales_channel_id+'/'+row.id))
}

export async function reviewBuckets(db: Pool, ids: string[]) {
  if (!ids.length) return []
  const { rows } = await db.query(`SELECT r->>'product_id' AS product_id,r->'rating' AS rating,count(*)::int AS n
    FROM d4u_content_record CROSS JOIN LATERAL jsonb_array_elements(nullif(payload->'reviews','null')) r
    WHERE key='product-reviews' AND deleted_at IS NULL AND r->>'product_id'=ANY($1::text[])
    AND r->>'status'='approved'
    AND (r->'parent_id' IS NULL OR r->'parent_id' IN ('null','false','0','""'))
    GROUP BY r->>'product_id',r->'rating'`,[ids])
  return rows
}

export async function hoverImages(db: Pool, ids: string[]) {
  if (!ids.length) return new Map<string,string>()
  const { rows } = await db.query(`SELECT DISTINCT ON (i.product_id) i.product_id,i.url FROM image i
    JOIN product p ON p.id=i.product_id
    WHERE i.product_id=ANY($1::text[]) AND i.deleted_at IS NULL AND i.url<>''
      AND i.url IS DISTINCT FROM p.thumbnail ORDER BY i.product_id,i.rank,i.id`,[ids])
  return new Map<string,string>(rows.map(row=>[row.product_id,row.url]))
}
