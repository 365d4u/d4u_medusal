import { database } from '../modules/payment-shared/security'
import { archiveDate, nativeOrders } from './woo-mobile-analytics'
import { requireWooMobileStaff, wooMobileOrigin, wooMobileReadOwner } from './woo-mobile-auth'
import { wooProductIdSql } from './woo-mobile-products'
import { wooMobileRoute } from './woo-mobile-response'
import { listOptions, localDate, wooError } from './woocommerce-contract'

// Preserve Woo product IDs across migration so that the product lookup and ranking agree.
// Only catalog lines participate. Custom amounts have no associated product.
export async function topSellingProducts(query:any, owner:string | undefined, zone=process.env.WOO_COMPAT_TIMEZONE || 'UTC') {
  const today = localDate(new Date(),zone)!.slice(0,10)
  const opts = listOptions({ after:query.after ?? today+'T00:00:00', before:query.before ?? today+'T23:59:59',
    per_page:query.per_page ?? 5, page:query.page },zone)
  if (opts.before! < opts.after!) throw wooError('rest_invalid_param','Invalid leaderboard period.')
  const paid = archiveDate('r','date_paid')
  const refundDate = archiveDate('r','date_created')
  const sql = `WITH ${nativeOrders},
    catalog AS MATERIALIZED (
      SELECT p.id,p.title,p.thumbnail,${wooProductIdSql('p')} AS woo_id FROM product p WHERE p.deleted_at IS NULL AND p.status='published'
    ), archived AS (
      SELECT r.payload,1 AS sign FROM d4u_content_record r
      WHERE $4::text IS NULL AND r.deleted_at IS NULL AND r.key LIKE 'order:%'
        AND COALESCE(r.payload->>'type','shop_order')='shop_order'
        AND upper(COALESCE(r.payload->'woo_rest'->>'currency',r.payload->>'currency','USD'))=$3
        AND (${paid}) >= $1 AND (${paid}) < $2
      UNION ALL SELECT r.payload,-1 FROM d4u_content_record r
      JOIN d4u_content_record parent ON parent.key='order:'||(r.payload->>'parent_order_id') AND parent.deleted_at IS NULL
      WHERE $4::text IS NULL AND r.deleted_at IS NULL AND r.key LIKE 'order:%' AND r.payload->>'type'='shop_order_refund'
        AND (${archiveDate('parent','date_paid')}) IS NOT NULL
        AND upper(COALESCE(parent.payload->'woo_rest'->>'currency',parent.payload->>'currency','USD'))=$3
        AND (${refundDate}) >= $1 AND (${refundDate}) < $2
    ), archived_lines AS (
      SELECT COALESCE(item->>'product_id',item#>>'{metadata,_product_id}') AS product_id,
        sign*abs(COALESCE(NULLIF(item->>'quantity',''),NULLIF(item#>>'{metadata,_qty}',''),'1')::numeric) AS quantity,
        sign*abs(COALESCE(NULLIF(item->>'total',''),NULLIF(item#>>'{metadata,_line_total}',''),'0')::numeric) AS amount
      FROM archived a CROSS JOIN LATERAL jsonb_array_elements(CASE WHEN jsonb_typeof(a.payload->'woo_rest'->'line_items')='array'
        THEN a.payload->'woo_rest'->'line_items' ELSE a.payload->'items' END) item
      WHERE item->>'type'='line_item' OR item ? 'product_id'
    ), native_movements AS (
      SELECT n.id AS order_id,n.version,s.paid_at,oi.item_id,oi.quantity AS sold_qty,
        COALESCE(oi.unit_price,li.unit_price) AS price,li.id,li.product_id,li.is_tax_inclusive,
        CASE WHEN s.paid_at >= $1 AND s.paid_at < $2 THEN oi.quantity ELSE 0 END
          - COALESCE(returns.qty,0) AS qty
      FROM native n JOIN settled s ON s.id=n.id
      JOIN order_item oi ON oi.order_id=n.id AND oi.version=n.version AND oi.deleted_at IS NULL
      JOIN order_line_item li ON li.id=oi.item_id AND li.deleted_at IS NULL AND li.product_id IS NOT NULL
      LEFT JOIN LATERAL (
        SELECT sum(ri.received_quantity) AS qty FROM "return" r
        JOIN return_item ri ON ri.return_id=r.id AND ri.item_id=li.id AND ri.deleted_at IS NULL
        WHERE r.order_id=n.id AND r.deleted_at IS NULL AND r.canceled_at IS NULL AND r.received_at >= $1 AND r.received_at < $2
      ) returns ON true
      WHERE COALESCE(n.metadata->>'woo_compat','false')<>'true' AND NOT COALESCE(n.metadata ? 'woo_mobile_fees',false)
    ), native_lines AS (
      SELECT c.woo_id,m.qty,m.qty*(m.price / CASE WHEN m.is_tax_inclusive THEN t.factor ELSE 1 END
        - COALESCE(d.discount/NULLIF(m.sold_qty,0),0)) AS amount
      FROM native_movements m JOIN catalog c ON c.id=m.product_id
      CROSS JOIN LATERAL (SELECT 1+COALESCE(sum(rate),0)/100 AS factor FROM order_line_item_tax_line
        WHERE item_id=m.id AND deleted_at IS NULL) t
      CROSS JOIN LATERAL (SELECT sum(amount / CASE WHEN is_tax_inclusive THEN t.factor ELSE 1 END) AS discount
        FROM order_line_item_adjustment WHERE item_id=m.id AND deleted_at IS NULL) d
      WHERE m.qty<>0
    ), combined AS (
      SELECT woo_id,qty,amount FROM native_lines UNION ALL
      SELECT c.woo_id,al.quantity,al.amount FROM archived_lines al JOIN catalog c ON c.woo_id::text=al.product_id
    )
    SELECT c.woo_id AS id,c.title,c.thumbnail,sum(lines.qty) AS quantity,round(sum(lines.amount),2) AS total
    FROM combined lines JOIN catalog c USING(woo_id) GROUP BY c.woo_id,c.title,c.thumbnail
    HAVING sum(lines.qty)>0 ORDER BY sum(lines.qty) DESC, sum(lines.amount) DESC,c.woo_id
    LIMIT $5 OFFSET $6`
  return (await database(process.env.DATABASE_URL!).query(sql,[opts.after,new Date(Date.parse(opts.before!)+1000).toISOString(),
    'USD',owner ?? null,opts.per_page,(opts.page-1)*opts.per_page])).rows
}

const escapeHtml = (value:string) => value.replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;')

// WC Analytics sends the image as an HTML <img>. The iOS ProductsReportItem
// decoder extracts src from the tag and decodes the three metrics as numbers.
export function mobileProductsReportRows(rows:any[], origin:string) {
  return rows.map(row => {
    const detail: {name:string; image?:string} = {name:row.title}
    if (row.thumbnail && URL.canParse(row.thumbnail,origin)) {
      const url = new URL(row.thumbnail,origin)
      if (url.protocol === 'https:' || url.protocol === 'http:') {
        detail.image = '<img src="' + escapeHtml(url.href).replace(/"/g,'&quot;') + '" />'
      }
    }
    return {product_id:Number(row.id), items_sold:Number(row.quantity), net_revenue:Number(row.total), extended_info:detail}
  })
}

export const mobileProductsReport = wooMobileRoute(async (req,res) => {
  const staff = await requireWooMobileStaff(req,'read')
  const rows = await topSellingProducts(req.query,wooMobileReadOwner(staff))
  return res.json(mobileProductsReportRows(rows,wooMobileOrigin()))
})

export function productsLeaderboard(rows:any[],origin:string) {
  return { id:'products', label:'Top products', headers:[
    {label:'Product', key:'product'}, {label:'Items sold', key:'items_sold'}, {label:'Net sales', key:'net_revenue'},
  ], rows:rows.map(row => [
    { display:`<a href="${origin}/wp-admin/admin.php?page=wc-admin&amp;path=/analytics/products&amp;filter=single_product&amp;products=${Number(row.id)}">${escapeHtml(row.title)}</a>`, value:row.title },
    { display:String(Number(row.quantity)), value:Number(row.quantity) },
    { display:`<span class="woocommerce-Price-amount amount"><span class="woocommerce-Price-currencySymbol">&#36;</span>${Number(row.total).toFixed(2)}</span>`, value:Number(row.total) },
  ]) }
}

export const mobileLeaderboards = (single=false) => wooMobileRoute(async (req,res) => {
  const staff=await requireWooMobileStaff(req,'read')
  const rows=await topSellingProducts(req.query,wooMobileReadOwner(staff))
  const board=productsLeaderboard(rows,wooMobileOrigin())
  return res.json(single ? board : [board])
})
