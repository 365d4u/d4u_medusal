import type { MedusaContainer } from "@medusajs/framework/types"
import { reconcilePaidNotifications } from "../lib/paid-notifications"
export default async function run(container: MedusaContainer) { await reconcilePaidNotifications(container) }
export const config = { name: 'd4u-paid-notifications', schedule: '* * * * *' }
