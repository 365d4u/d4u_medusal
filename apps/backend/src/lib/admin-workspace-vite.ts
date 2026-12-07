import path from 'node:path'

// Keep the pinned dashboard's forms, loaders and permissions; replace only its
// product page composition. Fail the build if an upgrade changes this boundary.
export function adminWorkspacePlugin() {
  let found = false
  return {
    name: 'd4u-product-workspace', enforce: 'pre' as const,
    transform(source: string, id: string) {
      if (!/\/@medusajs\/dashboard\/dist\/product-detail-[^/]+\.mjs$/.test(id.replace(/\\/g, '/')) || !source.includes('ProductDetail as Component')) return
      const start = source.indexOf('var ProductDetail = () => {')
      const tail = source.slice(start)
      const target = /jsx10\(\s*LayoutComposer,\s*\{/
      if (start < 0 || !target.test(tail) || !source.includes('ProductVariantSection') || !source.includes('useExtension')) throw Error('Review the product workspace adapter before upgrading Medusa.')
      found = true
      const component = path.resolve(process.cwd(), 'src/admin/lib/product-workspace.tsx').replace(/\\/g, '/')
      if (!source.includes('useUpdateProduct')) throw Error('Product update hook changed; review the inline editor adapter.')
      return `import D4uProductWorkspace from ${JSON.stringify(component)};\n` + source.slice(0,start) +
        `var D4uProductLayout = (props) => { const {getWidgetsForSections} = useExtension(); const {mutateAsync} = useUpdateProduct(props.data.id); return jsx10(D4uProductWorkspace, {...props, updateProduct:mutateAsync, widgets: getWidgetsForSections('product.details', ['main', 'side'])}); };\n` +
        tail.replace(target, 'jsx10(\n    D4uProductLayout,\n    {')
    },
    buildEnd(error?: Error) { if (!error && !found) throw Error('Product workspace target missing; review the pinned Medusa dashboard before publishing.') },
  }
}
