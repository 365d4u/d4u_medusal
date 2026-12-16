import type { Connection, Row } from '../modules/customization/store'

type Category = {
  id:string
  legacy_id:string | number | null
  handle:string
  name:string
  parent_category_id:string | null
  product_ids:string[]
}

// Old Woo trees carry images and links. Membership, visibility and counts must
// follow Medusa even while the compatibility feed still caches product copies.
export async function legacyCategories(db: Connection, snapshot?: unknown) {
  const {rows} = await db.query<Category>(`SELECT c.id,c.metadata->'legacy_id' AS legacy_id,
      c.handle,c.name,c.parent_category_id,
      ARRAY(SELECT pc.product_id FROM product_category_product pc
        JOIN product p ON p.id=pc.product_id AND p.deleted_at IS NULL AND p.status='published'
        WHERE pc.product_category_id=c.id) AS product_ids
    FROM product_category c WHERE c.deleted_at IS NULL AND c.is_active AND NOT c.is_internal
    ORDER BY c.rank,c.name,c.id`)
  const imported = new Map<string,Row>()
  function index(nodes: unknown) {
    if (!Array.isArray(nodes)) return
    for (const node of nodes) {
      if (!node?.slug) continue
      imported.set(node.slug,node)
      index(node.children)
    }
  }
  index(snapshot)
  const children = new Map<string | null,Category[]>()
  for (const c of rows) {
    const list = children.get(c.parent_category_id) ?? []
    list.push(c)
    children.set(c.parent_category_id,list)
  }
  const bySlug = new Map<string,Row>()
  const membership = new Map<string,{categories:Row[]; slugs:string[]; ids:string[]}>()
  // Only reachable public branches enter the tree or filters. A product assigned
  // to both a parent and a child counts once in that parent's subtree.
  function visit(c: Category, parent: string | number) {
    const old = imported.get(c.handle)
    const id = c.legacy_id ?? old?.id ?? c.id
    const products = new Set(c.product_ids)
    const nodes = (children.get(c.id) ?? []).map(child=>{
      const branch = visit(child,id)
      for (const product of branch.products) products.add(product)
      return branch.node
    })
    const fields = {id,name:c.name,slug:c.handle,parent,count:products.size,url:old?.url ?? '/product-category/'+c.handle+'/'}
    const node = {...old,...fields,children:nodes}
    bySlug.set(c.handle,node)
    for (const product of products) {
      const entry = membership.get(product) ?? {categories:[],slugs:[],ids:[]}
      entry.slugs.push(c.handle)
      entry.ids.push(String(id))
      if (id !== c.id) entry.ids.push(c.id)
      membership.set(product,entry)
    }
    for (const product of c.product_ids) membership.get(product)!.categories.push(fields)
    return {products,node}
  }
  const tree = (children.get(null) ?? []).map(c=>visit(c,0).node)

  function project(p: Row) {
    const current = membership.get(p.medusa_id)
    const slugs = current?.slugs ?? []
    const categories = (current?.categories ?? []).map(c=>({
      ...(Array.isArray(p.categories) && p.categories.find(old=>old.slug === c.slug)),...c,
    }))
    return {...p,categories,category_slugs:slugs,category_ids:current?.ids ?? [],is_semi:slugs.includes('semi-custom')}
  }
  return {tree,bySlug,project}
}
