import { contentId, reviewStatuses } from '../../../contracts/src/content-cli'
import type { CatalogCliTaxonomyResponse } from '../../../contracts/src/catalog-cli'
import { api, output } from '../runtime'

const products = ['search', 'category', 'status']
const reviews = ['rating', 'status']
export const readFilters: Record<string, string[]> = {
  catalog: products, product: products, category: ['parent', 'tree'], daily: ['status'],
  review: reviews, reviews, 'customer-say': reviews,
}
interface Flags {
  q?: string; search?: string; category?: string; status?: string; rating?: string
  parent?: string; tree?: boolean; limit?: string; offset?: string; json?: boolean
}
type Row = Record<string, unknown>
type Page = { count: number; limit: number; offset: number } & Record<string, unknown>
type Category = CatalogCliTaxonomyResponse['categories'][number]
const missing = () => new Error('HTTP 404 未找到记录，请检查 ID 或 handle')

function showDetail(key: string, row: Row) {
  output({ [key]: row }, () => {
    for (const [field, value] of Object.entries(row)) {
      if (Array.isArray(value) && value.length) {
        console.log(field)
        console.table(value)
      } else console.log(field + ':', value ?? '—')
    }
  })
}

function showPage(page: Page, key: string) {
  const rows = page[key] as Row[]
  if (!Array.isArray(rows)) throw new Error('无效的列表响应，请检查服务端版本')
  output(page, () => {
    const { count, limit, offset } = page
    console.table(rows.map(row => {
      const { id, title, handle, status, rating, record_id, product_code, completed_at, reviewer_name, content_preview } = row
      if (key === 'items') return { record_id, product_code, completed_at, status }
      if (key === 'reviews') return { id, reviewer_name, rating, status, content_preview }
      if (key === 'categories') return { id, handle, name: '  '.repeat(Number(row.depth ?? 0)) + row.name, parent: row.parent_category_id }
      return { id, handle, title, status }
    }))
    console.log('共 ' + count + ' 条，limit=' + limit + ' offset=' + offset +
      (offset + limit < count ? '，下一页 --offset ' + (offset + limit) : ''))
  })
}

async function categories(id: string | undefined, flags: Flags, limit: number, offset: number) {
  if (id) {
    if (!/^[\w-]{1,160}$/.test(id)) throw missing()
    const {category, parent, children,live_version,active_drafts} = await api().get<{
      category: Category; parent: Category|null; children: Category[]; live_version:number|null; active_drafts:unknown[]
    }>('categories/'+id+'/page')
    return showDetail('category',{ ...category,parent,children,live_version,active_drafts })
  }
  const { categories } = await api().get<CatalogCliTaxonomyResponse>('taxonomy')
  const byId = new Map(categories.map(c => [c.id, c]))
  const children = new Map<string | null, Category[]>()
  for (const c of categories) {
    const parent = c.parent_category_id && byId.has(c.parent_category_id) ? c.parent_category_id : null
    if (!children.has(parent)) children.set(parent, [])
    children.get(parent)!.push(c)
  }
  function resolve(value: string) {
    const row = byId.get(value) ?? categories.find(c => c.handle === value)
    if (!row) throw missing()
    return row
  }
  const parent = flags.parent === undefined ? null : resolve(flags.parent).id
  const roots = children.get(parent) ?? []
  const rows: (Category & { depth?: number })[] = []
  const seen = new Set<string>()
  function visit(row: Category, depth: number) {
    if (seen.has(row.id)) return
    seen.add(row.id)
    rows.push({ ...row, depth })
    for (const child of children.get(row.id) ?? []) visit(child, depth + 1)
  }
  if (flags.tree) {
    for (const row of roots) visit(row, 0)
    if (!parent) for (const row of categories) visit(row, 0)
  } else rows.push(...(parent ? roots : categories))
  const q = flags.q?.toLowerCase() ?? ''
  const filtered = rows.filter(c => [c.name, c.handle, c.id].some(value => value.toLowerCase().includes(q)))
  showPage({ categories: filtered.slice(offset, offset + limit), count: filtered.length, limit, offset }, 'categories')
}

export async function readCommand(command: string, [action, ...args]: string[], flags: Flags) {
  const get = action === 'get'
  if (get ? args.length !== 1 || !args[0].trim() : args.length !== 0)
    throw new Error(get ? '请指定一个 ID 或 handle' : 'Unexpected list arguments')
  const { limit = '20', offset = '0', status, rating } = flags
  if (!/^\d+$/.test(limit) || +limit < 1 || +limit > 100) throw new Error('Choose --limit from 1 to 100')
  if (!/^\d+$/.test(offset) || !Number.isSafeInteger(+offset)) throw new Error('Invalid --offset')
  if (command === 'category') return categories(args[0], flags, +limit, +offset)

  const domain = ['catalog', 'product'].includes(command) ? 'products' : command === 'daily' ? 'daily' : 'reviews'
  const key = domain === 'daily' ? 'items' : domain
  if (get) {
    const params = new URLSearchParams()
    if (domain === 'products') params.set('lookup', args[0])
    else {
      params.set('ids', contentId(args[0]))
      params.set('detail', '1')
    }
    const data = await api().get<{ product?: Row; items?: Row[]; reviews?: Row[] }>(domain + '/status?' + params)
    if (domain === 'products') {
      if (!data.product) throw missing()
      return showDetail('product', data.product)
    }
    const row = (domain === 'daily' ? data.items : data.reviews)?.[0]
    if (!row) throw missing()
    if (!Array.isArray(row.media)) throw new Error('服务端未提供详情，请升级服务端')
    return showDetail(domain === 'daily' ? 'item' : 'review', row)
  }

  const statuses = domain === 'reviews' ? [...reviewStatuses] : domain === 'daily' ? ['draft','published'] :
    ['draft','published','proposed','rejected']
  if (status !== undefined && status !== 'all' && !statuses.includes(status)) throw new Error('Invalid --status')
  if (rating !== undefined && !/^[1-5]$/.test(rating)) throw new Error('Choose --rating from 1 to 5')
  if (flags.q !== undefined && flags.search !== undefined) throw new Error('Choose --q or --search')
  const params = new URLSearchParams({ limit })
  for (const [name, value] of Object.entries({ offset: flags.offset, q: flags.q ?? flags.search, category: flags.category, status, rating }))
    if (value !== undefined) params.set(name, value)
  const page = await api().get<Page>(domain + '/list?' + params)
  // Older servers silently ignore unknown filters. Never report unfiltered totals as star counts.
  if (rating && page.rating !== Number(rating)) throw new Error('服务端未确认星级筛选，请升级服务端')
  showPage(page, key)
}
