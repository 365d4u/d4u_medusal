import type { Pool } from 'pg'
import type { CatalogProductsQuery } from '../shared/contracts'

// Imported product metadata also contains descriptions, galleries and entire
// legacy variant arrays. Only project the keys the listing actually consumes.
export async function productHeaders(db: Pool, channels: string[], input: CatalogProductsQuery) {
  const { rows } = await db.query(`WITH RECURSIVE subtree(id) AS (
    SELECT id FROM product_category WHERE id=$2 AND deleted_at IS NULL AND is_active AND NOT is_internal
    UNION SELECT c.id FROM product_category c JOIN subtree s ON c.parent_category_id=s.id
      WHERE c.deleted_at IS NULL AND c.is_active AND NOT c.is_internal
  ), visible AS (
    SELECT DISTINCT sc.product_id FROM product_sales_channel sc JOIN sales_channel c ON c.id=sc.sales_channel_id
    WHERE sc.sales_channel_id=ANY($1::text[]) AND sc.deleted_at IS NULL AND c.deleted_at IS NULL
  )
  SELECT p.id,p.title,p.subtitle,p.handle,p.thumbnail,p.created_at,
    jsonb_build_object('is_ready_to_ship',m.is_ready_to_ship,'requires_quote',m.requires_quote,
      'menu_order',m.menu_order,'total_sales',m.total_sales,'legacy',to_jsonb(l)) AS metadata,
    coalesce(categories.handles,'{}') AS category_handles,categories.is_high_custom
  FROM visible JOIN product p ON p.id=visible.product_id
    LEFT JOIN LATERAL (SELECT array_agg(c.handle) FILTER (WHERE c.is_active AND NOT c.is_internal) AS handles,
      bool_or(c.handle='high-custom') AS is_high_custom FROM product_category_product pc
      JOIN product_category c ON c.id=pc.product_category_id WHERE pc.product_id=p.id AND c.deleted_at IS NULL) categories ON true
    LEFT JOIN LATERAL jsonb_to_record(CASE WHEN jsonb_typeof(p.metadata)='object' THEN p.metadata END) m(legacy jsonb,is_ready_to_ship jsonb,
      requires_quote jsonb,menu_order jsonb,total_sales jsonb) ON true
    LEFT JOIN LATERAL jsonb_to_record(CASE WHEN jsonb_typeof(m.legacy)='object' THEN m.legacy END) l(id jsonb,sort jsonb,total_sales jsonb,favorites_count jsonb,
      is_ready_to_ship jsonb,category_slugs jsonb,seckill jsonb,sale_price_list_id jsonb) ON true
  WHERE p.deleted_at IS NULL AND p.status='published'
    AND ($2::text IS NULL OR EXISTS (SELECT 1 FROM product_category_product pc JOIN subtree s
      ON s.id=pc.product_category_id WHERE pc.product_id=p.id))
    AND ($3::text IS NULL OR p.collection_id=$3)
    AND ($4::text IS NULL OR $4 IN (SELECT jsonb_array_elements_text(nullif(m.legacy->'brand_ids','null'))
      UNION ALL SELECT jsonb_array_elements_text(nullif(m.legacy->'brand_slugs','null'))))
    AND ($5::text IS NULL OR m.legacy->'tag_slugs' ? $5 OR EXISTS (
      SELECT 1 FROM product_tags pt JOIN product_tag t ON t.id=pt.product_tag_id
      WHERE pt.product_id=p.id AND t.deleted_at IS NULL AND (t.id=$5 OR t.value=$5)))
    AND ($6::text IS NULL OR strpos(lower(p.title),lower($6))>0 OR strpos(lower(p.description),lower($6))>0
      OR p.id IN (SELECT v.product_id FROM product_variant v
        WHERE v.deleted_at IS NULL AND strpos(lower(v.sku),lower($6))>0))`,
    [channels,input.category_id ?? null,input.collection_id ?? null,input.legacy_collection ?? null,input.tag ?? null,input.q ?? null])
  return rows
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

export async function productVariants(db: Pool, productIds: string[]) {
  const { rows } = await db.query(`SELECT v.product_id,v.id,v.title,v.allow_backorder,v.manage_inventory,
    jsonb_build_object('requires_quote',m.requires_quote,'source_stock_status',m.source_stock_status,
      'sale',m.sale,'catalog_pricing',to_jsonb(cp)) AS metadata,
    ps.id AS price_set_id, ARRAY(
      SELECT jsonb_build_object('value',val.value,'option',jsonb_build_object('title',o.title))
      FROM product_variant_option vo JOIN product_option_value val ON val.id=vo.option_value_id
      LEFT JOIN product_option o ON o.id=val.option_id AND o.deleted_at IS NULL
      WHERE vo.variant_id=v.id AND val.deleted_at IS NULL
    ) AS options
    FROM product_variant v LEFT JOIN product_variant_price_set link ON link.variant_id=v.id AND link.deleted_at IS NULL
    LEFT JOIN price_set ps ON ps.id=link.price_set_id AND ps.deleted_at IS NULL
    LEFT JOIN LATERAL jsonb_to_record(CASE WHEN jsonb_typeof(v.metadata)='object' THEN v.metadata END)
      m(requires_quote jsonb,source_stock_status text,sale jsonb,catalog_pricing jsonb) ON true
    LEFT JOIN LATERAL jsonb_to_record(CASE WHEN jsonb_typeof(m.catalog_pricing)='object' THEN m.catalog_pricing END)
      cp(title text,options jsonb,regular_price jsonb,sale jsonb) ON true
    WHERE v.product_id=ANY($1::text[]) AND v.deleted_at IS NULL`,[productIds])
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
  ) SELECT DISTINCT id FROM per_item GROUP BY id,sales_channel_id
    HAVING bool_and(CASE WHEN required_quantity>0 THEN available>=required_quantity
      WHEN required_quantity<0 THEN available<=required_quantity ELSE available>0 END)`,[variantIds,channels])
  return new Set<string>(rows.map(row=>row.id))
}

export async function reviewBuckets(db: Pool, ids: string[]) {
  if (!ids.length) return []
  const { rows } = await db.query(`SELECT r->>'product_id' AS product_id,r->'rating' AS rating,count(*)::int AS n
    FROM d4u_content_record CROSS JOIN LATERAL jsonb_array_elements(nullif(payload->'reviews','null')) r
    WHERE key='product-reviews' AND deleted_at IS NULL AND r->>'product_id'=ANY($1::text[])
    AND (r->'status' IS NULL OR r->'status' IN ('null','false','0','""','"approved"'))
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
