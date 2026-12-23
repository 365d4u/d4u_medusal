export interface ProductContext {
  item_id: string
  item_name: string
  pricing_mode: 'standard' | 'custom_quote'
  page_type: 'product'
}

let active: { product: ProductContext; pathname?: string; gallerySent: boolean } | undefined
function pathname() {
  return typeof window === 'undefined' ? undefined : window.location?.pathname
}

export function registerProductContext(product: ProductContext) {
  const view = { product, pathname: pathname(), gallerySent: false }
  active = view
  return () => {
    if (active === view) active = undefined
  }
}

export function currentProductView() {
  return active?.pathname === pathname() ? active : undefined
}
