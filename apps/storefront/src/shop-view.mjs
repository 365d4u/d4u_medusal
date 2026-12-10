import { escape, money } from './views.mjs'

const sorting = {
  menu_order: 'Default sorting',
  popularity: 'Sort by popularity',
  rating: 'Sort by average rating',
  date: 'Sort by latest',
  price: 'Sort by price: low to high',
  'price-desc': 'Sort by price: high to low',
}
export const shopSort = value => Object.hasOwn(sorting, value) ? value : 'menu_order'

export function shopContent({ products, total, max_pages }, { page, size, order, search }) {
  const rangeStart = (page - 1) * size + 1
  const pageLink = number => {
    const query = new URLSearchParams({ paged: number, orderby: order })
    if (search) query.set('s', search)
    return escape(`/shop/?${query}`)
  }
  const nearbyPages = [...new Set([1, page - 1, page, page + 1, max_pages])]
    .filter(number => number > 0 && number <= max_pages)
    .sort((left, right) => left - right)

  return {
    SHOP_COUNT: products.length ? `Showing ${rangeStart}–${rangeStart + products.length - 1} of ${total} results` : 'No products found',
    SHOP_SEARCH: search ? `<input type="hidden" name="s" value="${escape(search)}">` : '',
    SHOP_SORT: Object.entries(sorting).map(([value, label]) => `<option value="${value}"${value === order ? ' selected' : ''}>${label}</option>`).join(''),
    SHOP_PRODUCTS: products.map(product => {
      const url = escape(product.url)
      const title = escape(product.name)
      const price = product.price === '' || product.price == null ? '' : money(product.price)
      return `<li class="shop-product">
        <a href="${url}"><img alt="${title}" src="${escape(product.image || '/assets/brand/product-placeholder.svg')}" loading="lazy" width="600" height="600"></a>
        <h2><a href="${url}">${title}</a></h2>
        <p class="shop-price">${price}</p>
        <a class="content-button__link has-small-font-size" href="${url}" aria-label="Select options for ${title}">Select options</a>
      </li>`
    }).join(''),
    SHOP_PAGINATION: max_pages > 1 ? `<nav class="alignwide shop-pagination" aria-label="Shop pages">${nearbyPages.map(number => `<a href="${pageLink(number)}"${number === page ? ' aria-current="page"' : ''}>${number}</a>`).join('')}</nav>` : '',
  }
}
