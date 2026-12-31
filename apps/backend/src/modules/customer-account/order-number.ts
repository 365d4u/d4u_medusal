import { requireCustomOrderAdminMutations } from '../../lib/flow-transition-guards'
import type { Connection } from '../customization/store'

const months = ['JAN', 'FEB', 'MAR', 'APR', 'MAY', 'JUN', 'JUL', 'AUG', 'SEP', 'OCT', 'NOV', 'DEC']

// Fixed UTC+8 company calendar. Neither the host locale nor the PG timezone
// determines the month or its English abbreviation.
function orderMonth(now: Date) {
  const beijing = new Date(now.getTime() + 8 * 3600000)
  return beijing.toISOString().slice(2, 4) + months[beijing.getUTCMonth()]
}

// An installation may have only some of the source modules. PostgreSQL resolves
// relation names at parse time, so only include tables that actually exist.
// Keep soft-deleted numbers reserved and include both aliases of each piece.
async function orderHistory(db: Connection) {
  const {
    rows: [tables],
  } = await db.query(`SELECT
    to_regclass('public.d4u_order') IS NOT NULL AS orders,
    to_regclass('public.d4u_flow_order_staging') IS NOT NULL AS flow,
    to_regclass('public.d4u_custom_order') IS NOT NULL AS custom`)
  const sources: string[] = []
  if (tables.orders) {
    sources.push(
      'SELECT upper(btrim(order_no)) AS no FROM public.d4u_order',
      'SELECT upper(btrim(legacy_order_no)) AS no FROM public.d4u_order WHERE legacy_order_no IS NOT NULL',
    )
  }
  if (tables.flow) {
    sources.push(
      'SELECT upper(btrim(order_no)) AS no FROM public.d4u_flow_order_staging',
      'SELECT upper(btrim(flow_product_no)) AS no FROM public.d4u_flow_order_staging',
    )
  }
  if (tables.custom) sources.push('SELECT upper(btrim(order_no)) AS no FROM public.d4u_custom_order')
  return sources.join(' UNION ALL ') || 'SELECT NULL::text AS no WHERE false'
}

// Backfill can race with live orders. Update only months that actually advance,
// without consuming a number or touching timestamps on a replay.
export async function syncOrderMonthlySequences(db: Connection) {
  const history = await orderHistory(db)
  await db.query(
    `INSERT INTO public.d4u_order_monthly_seq AS seq(order_month,last_seq)
    SELECT substr(no,3,5),max(substr(no,8)::bigint) FROM (${history}) history
    WHERE no ~ $1 GROUP BY 1 ORDER BY 1
    ON CONFLICT (order_month) DO UPDATE
      SET last_seq=greatest(seq.last_seq,excluded.last_seq),updated_at=now()
      WHERE seq.last_seq<excluded.last_seq`,
    ['^CD[0-9]{2}(' + months.join('|') + ')[0-9]+$'],
  )
}

// Hold the lock through order and source insertion. Historical imports can
// arrive after bootstrap, so recheck the numeric high-water mark on every issue.
export async function allocateNextOrderNo(db: Connection, now = new Date()) {
  requireCustomOrderAdminMutations()
  const month = orderMonth(now)
  await db.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))', ['d4u:order-monthly-seq:' + month])
  const history = await orderHistory(db)
  for (;;) {
    const {
      rows: [counter],
    } = await db.query(
      `INSERT INTO public.d4u_order_monthly_seq AS seq(order_month,last_seq)
      SELECT $1,coalesce(max(substr(no,8)::bigint),0)+1 FROM (${history}) history WHERE no ~ $2
      ON CONFLICT (order_month) DO UPDATE
        SET last_seq=greatest(seq.last_seq+1,excluded.last_seq),updated_at=now()
      RETURNING last_seq::text`,
      [month, '^CD' + month + '[0-9]+$'],
    )
    const no = 'CD' + month + counter.last_seq.padStart(4, '0')
    // A legacy writer may have committed between calibration and this check.
    const { rows } = await db.query(`SELECT 1 FROM (${history}) history WHERE no=$1 LIMIT 1`, [no])
    if (!rows.length) return no
  }
}
