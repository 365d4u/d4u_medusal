import { requireLegacyImport } from '../lib/legacy-import'
import fs from "node:fs"
import path from "node:path"
import type { ExecArgs } from "@medusajs/framework/types"
import { ContainerRegistrationKeys, Modules } from "@medusajs/framework/utils"
import {
  createApiKeysWorkflow, createProductsWorkflow, createRegionsWorkflow,
  createSalesChannelsWorkflow, createShippingProfilesWorkflow,
  linkSalesChannelsToApiKeyWorkflow, updateStoresWorkflow,
  createProductCategoriesWorkflow,
} from "@medusajs/medusa/core-flows"
import { LEGACY_CONTENT } from "../modules/legacy-content"

export default async function importWordPress({ container }: ExecArgs) {
  requireLegacyImport('import-wordpress')
  const source = process.env.WORDPRESS_IMPORT_FILE
  if (!source) throw new Error("WORDPRESS_IMPORT_FILE is required")
  const data = JSON.parse(fs.readFileSync(path.resolve(source), "utf8"))
  const logger = container.resolve(ContainerRegistrationKeys.LOGGER)
  const productModule = container.resolve(Modules.PRODUCT)
  const channelModule = container.resolve(Modules.SALES_CHANNEL)
  const regionModule = container.resolve(Modules.REGION)
  const storeModule = container.resolve(Modules.STORE)
  const apiKeyModule = container.resolve(Modules.API_KEY)
  const fulfillment = container.resolve(Modules.FULFILLMENT)
  const content: any = container.resolve(LEGACY_CONTENT)
  let [channel] = await channelModule.listSalesChannels({ name: "365D4U Storefront" })
  if (!channel) [channel] = (await createSalesChannelsWorkflow(container).run({ input: { salesChannelsData: [{ name: "365D4U Storefront" }] } })).result
  const [store] = await storeModule.listStores()
  const useDefaultName = !store.name || ["Medusa Store", "365D4U Commerce"].includes(store.name)
  await updateStoresWorkflow(container).run({
    input: {
      selector: { id: store.id },
      update: {
        ...(useDefaultName ? { name: "365d4u Store" } : {}),
        default_sales_channel_id: channel.id,
        supported_currencies: [{ currency_code: "usd", is_default: true }],
      },
    },
  })
  let [region] = await regionModule.listRegions({ name: "365D4U International" })
  if (!region) [region] = (await createRegionsWorkflow(container).run({ input: { regions: [{ name: "365D4U International", currency_code: "usd", countries: ["us", "ca", "gb", "au", "nz", "de", "fr", "it", "es", "nl", "be", "ie", "se", "no", "dk", "ch", "jp", "sg", "hk"], payment_providers: [] }] } })).result
  let [profile] = await fulfillment.listShippingProfiles({ type: "default" })
  if (!profile) [profile] = (await createShippingProfilesWorkflow(container).run({ input: { data: [{ name: "365D4U Shipping", type: "default" }] } })).result
  let [key] = await apiKeyModule.listApiKeys({ title: "365D4U Storefront", type: "publishable" })
  if (!key) {
    [key] = (await createApiKeysWorkflow(container).run({ input: { api_keys: [{ title: "365D4U Storefront", type: "publishable", created_by: "migration" }] } })).result
    await linkSalesChannelsToApiKeyWorkflow(container).run({ input: { id: key.id, add: [channel.id] } })
  }
  // Stable category mapping. Parents are imported before their children.
  const categoryMap: Record<string, string> = {}
  const pending = [...data.categories]
  while (pending.length) {
    const i = pending.findIndex((c: any) => !c.parent || categoryMap[c.parent])
    if (i < 0) throw new Error("Source category hierarchy contains a cycle or missing parent")
    const category = pending.splice(i, 1)[0]
    let [existing] = await productModule.listProductCategories({ handle: category.slug })
    if (!existing) [existing] = (await createProductCategoriesWorkflow(container).run({ input: { product_categories: [{ name: category.name, handle: category.slug, description: category.description, is_active: true, parent_category_id: category.parent ? categoryMap[category.parent] : undefined, metadata: { legacy_id: category.id } }] } })).result
    categoryMap[category.id] = existing.id
  }
  let imported = 0, skipped = 0
  for (const p of data.products) {
    const [existing] = await productModule.listProducts({ handle: p.handle })
    if (existing) {
      if (Number(existing.metadata?.legacy_id) !== p.legacy_id) throw new Error(`Handle collision for source product ${p.legacy_id}`)
      skipped++; continue
    }
    await createProductsWorkflow(container).run({ input: { products: [{
      title: p.title, handle: p.handle, description: p.description, status: p.status,
      thumbnail: p.thumbnail || undefined,
      images: p.images.filter(Boolean).map((url: string) => ({ url })),
      options: p.options,
      category_ids: p.legacy.categories.map((c: any) => categoryMap[c.id]).filter(Boolean),
      sales_channels: [{ id: channel.id }], shipping_profile_id: profile.id,
      metadata: { legacy_id: p.legacy_id, source: "wordpress", legacy: p.legacy, ...(p.description_migration?{description_migration:p.description_migration}:{}) },
      variants: p.variants.map((v: any) => ({
        title: v.title, sku: v.sku, options: v.options,
        // Managed inventory remains managed. Levels are imported separately before checkout is enabled.
        manage_inventory: v.manage_inventory, allow_backorder: v.allow_backorder,
        prices: v.price === null ? [] : [{ currency_code: "usd", amount: v.price }],
        metadata: { legacy_id: v.legacy_id, source_stock: v.stock, source_stock_status: v.stock_status, source_regular_price: v.regular_price, requires_quote: v.price === null },
      })),
    }] } })
    imported++
    if (imported % 25 === 0) logger.info(`Imported ${imported} source products; skipped ${skipped}`)
  }
  for (const [name, payload] of Object.entries({ ...data.content, migration: { exported_at: data.exported_at, product_count: data.products.length }, store: { region_id: region.id, sales_channel_id: channel.id } })) {
    const [existing] = await content.listContentRecords({ key: name })
    if (existing) await content.updateContentRecords({ id: existing.id, payload })
    else await content.createContentRecords({ key: name, payload })
  }
  logger.info(`Migration finished: ${imported} created, ${skipped} already mapped. Region: ${region.id}. Publishable key available in Admin Settings / Publishable API Keys.`)
}
