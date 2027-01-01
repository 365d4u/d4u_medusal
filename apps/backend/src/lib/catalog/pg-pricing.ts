import type { Connection } from '../../modules/customization/store'

type Context = { currency_code: string; quantity?: number; region_id?: string; [key: string]: unknown }
type Price = {
  id: string
  price_set_id: string
  amount: string
  raw_amount: unknown
  currency_code: string
  min_quantity: string | null
  max_quantity: string | null
  price_list_id: string | null
  price_list_type: 'override' | 'sale' | null
  tax_inclusive: boolean
}

// Flatten customer.groups[].id etc. A rule matches at most once even if several
// group IDs match. Numeric comparisons apply only to scalar numeric context.
function ruleContext(context: Record<string, unknown>) {
  const entries: { attribute: string; value: unknown; numeric: boolean }[] = []
  function visit(value: unknown, attribute: string, array = false) {
    if (Array.isArray(value)) {
      for (const item of value) visit(item, attribute, array || value.length !== 1 || attribute.includes('.'))
    } else if (value && typeof value === 'object') {
      for (const [key, item] of Object.entries(value)) visit(item, attribute + '.' + key, array)
    } else if (value != null && (array || value !== '')) {
      entries.push({ attribute, value, numeric: !array && typeof value === 'number' })
    }
  }
  for (const [key, value] of Object.entries(context)) visit(value, key)
  return JSON.stringify(entries)
}

const pricesSql = `
  WITH ctx AS MATERIALIZED (
    SELECT * FROM jsonb_to_recordset($4::jsonb) AS t(attribute text, value jsonb, numeric boolean)
  ), active_lists AS (
    SELECT l.id, l.type, l.rules_count FROM price_list l
    WHERE l.deleted_at IS NULL AND l.status='active'
      AND (l.starts_at IS NULL OR l.starts_at <= now())
      AND (l.ends_at IS NULL OR l.ends_at >= now())
      AND (l.rules_count=0 OR l.rules_count=(
        SELECT count(*) FROM price_list_rule r
        WHERE r.price_list_id=l.id AND r.deleted_at IS NULL
          AND EXISTS (SELECT FROM ctx c WHERE c.attribute=r.attribute AND r.value @> c.value)
      ))
  ), preferences AS (
    SELECT attribute, is_tax_inclusive FROM price_preference
    WHERE deleted_at IS NULL AND ((attribute='currency_code' AND value=$5 AND value=$2)
      OR (attribute='region_id' AND value=$6))
  )
  SELECT p.id, p.price_set_id, p.amount, p.raw_amount, p.currency_code,
         p.min_quantity, p.max_quantity, p.price_list_id, l.type AS price_list_type,
         coalesce(CASE WHEN rules.region THEN
            (SELECT is_tax_inclusive FROM preferences WHERE attribute='region_id') END,
            (SELECT is_tax_inclusive FROM preferences WHERE attribute='currency_code'), false) AS tax_inclusive
  FROM price p
  LEFT JOIN active_lists l ON l.id=p.price_list_id
  CROSS JOIN LATERAL (
    SELECT bool_or(r.attribute='region_id' AND r.value=$6) AS region,
           count(*) FILTER (WHERE EXISTS (
             SELECT FROM ctx c WHERE c.attribute=r.attribute AND
               CASE WHEN NOT c.numeric OR r.operator='eq' THEN r.value=c.value #>> '{}'
                    WHEN r.operator='gt' THEN c.value::numeric > r.value::numeric
                    WHEN r.operator='gte' THEN c.value::numeric >= r.value::numeric
                    WHEN r.operator='lt' THEN c.value::numeric < r.value::numeric
                    WHEN r.operator='lte' THEN c.value::numeric <= r.value::numeric END
           )) AS matched
    FROM price_rule r WHERE r.price_id=p.id AND r.deleted_at IS NULL
  ) rules
  WHERE p.price_set_id=ANY($1::text[]) AND p.deleted_at IS NULL AND p.currency_code=$2
    AND (p.min_quantity IS NULL OR p.min_quantity <= coalesce($3::numeric,1))
    AND ($3::numeric IS NULL OR p.max_quantity IS NULL OR p.max_quantity >= $3)
    AND (p.price_list_id IS NULL OR l.id IS NOT NULL)
    AND (p.rules_count=0 OR p.rules_count=rules.matched)
  ORDER BY p.price_list_id IS NOT NULL DESC, p.rules_count + coalesce(l.rules_count,0) DESC, p.amount ASC`

function metadata(p?: Price) {
  return {
    id: p?.id ?? null, price_list_id: p?.price_list_id ?? null, price_list_type: p?.price_list_type ?? null,
    min_quantity: Number(p?.min_quantity) || null, max_quantity: Number(p?.max_quantity) || null,
  }
}

// Amounts are currency units. Customization deposits in cents never enter this calculation.
export async function calculatePricesPg(db: Connection, priceSetIds: string[], context: Context) {
  const { currency_code, quantity, ...rules } = context
  if (!currency_code) throw new Error('Currency code required')
  if (!priceSetIds.length) return []
  const { rows } = await db.query<Price>(pricesSql, [
    priceSetIds, currency_code.toLowerCase(), quantity ?? null, ruleContext(rules), currency_code, context.region_id ?? null,
  ])
  // The most specific list wins before comparing amounts. A matching override
  // also replaces the reference price for a higher-ranked sale.
  const sets = new Map<string, { list?: Price; override?: Price; base?: Price }>()
  for (const price of rows) {
    const set = sets.get(price.price_set_id) ?? {}
    if (!price.price_list_id) set.base ??= price
    else {
      set.list ??= price
      if (price.price_list_type === 'override') set.override ??= price
    }
    sets.set(price.price_set_id, set)
  }
  return priceSetIds.flatMap(id => {
    const set = sets.get(id)
    if (!set) return []
    const original = set.override ?? set.base
    const list = set.list
    const calculated = list && (list.price_list_type === 'override' || !original ||
      Number(list.amount) <= Number(original.amount)) ? list : original!
    return [{
      id, currency_code: calculated.currency_code,
      calculated_amount: Number(calculated.amount), original_amount: original ? Number(original.amount) : null,
      raw_calculated_amount: calculated.raw_amount ?? null, raw_original_amount: original?.raw_amount ?? null,
      calculated_price: metadata(calculated), original_price: metadata(original),
      is_calculated_price_price_list: !!calculated.price_list_id, is_original_price_price_list: !!original?.price_list_id,
      is_calculated_price_tax_inclusive: calculated.tax_inclusive, is_original_price_tax_inclusive: original?.tax_inclusive ?? false,
    }]
  })
}
