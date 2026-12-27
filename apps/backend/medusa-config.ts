import { iamEnabled, passwordEnabled } from './src/modules/staff-iam/config'
import { loadEnv, defineConfig } from '@medusajs/framework/utils'
import { mediaFileProvider } from './src/lib/media-storage'
import { registerWooLogRedaction } from './src/lib/woocommerce-logging'

loadEnv(process.env.NODE_ENV || 'development', process.cwd())
registerWooLogRedaction()

const providers: any[] = []
providers.push({
  resolve: "./src/modules/paypal", id: "paypal", options: {
    client_id: process.env.PAYPAL_CLIENT_ID, client_secret: process.env.PAYPAL_CLIENT_SECRET,
    webhook_id: process.env.PAYPAL_WEBHOOK_ID, environment: process.env.PAYPAL_ENVIRONMENT || "sandbox",
    storefront_url: process.env.STOREFRONT_URL, database_url: process.env.DATABASE_URL, session_secret: process.env.COOKIE_SECRET,
    runtime_config: true,
  },
})
providers.push({
  resolve: "./src/modules/oceanpayment", id: "oceanpayment", options: {
    account: process.env.OCEAN_ACCOUNT, terminal: process.env.OCEAN_TERMINAL, secure_code: process.env.OCEAN_SECURE_CODE,
    public_key: process.env.OCEAN_PUBLIC_KEY,
    applepay_terminal: process.env.OCEAN_APPLEPAY_TERMINAL, applepay_secure_code: process.env.OCEAN_APPLEPAY_SECURE_CODE,
    environment: process.env.OCEAN_ENVIRONMENT || "sandbox", storefront_url: process.env.STOREFRONT_URL,
    backend_url: process.env.PUBLIC_BACKEND_URL, database_url: process.env.DATABASE_URL, session_secret: process.env.COOKIE_SECRET,
    runtime_config: true,
  },
})

module.exports = defineConfig({
  admin: { disable: true },
  projectConfig: {
    databaseUrl: process.env.DATABASE_URL,
    redisUrl: process.env.REDIS_URL,
    http: {
      storeCors: process.env.STORE_CORS!,
      adminCors: process.env.ADMIN_CORS!,
      authCors: process.env.AUTH_CORS!,
      jwtSecret: process.env.JWT_SECRET!,
      cookieSecret: process.env.COOKIE_SECRET!,
      authMethodsPerActor: {
        user: [...(passwordEnabled() ? ['emailpass'] : []), ...(iamEnabled() ? [] : ['feishu'])],
        customer: ['customer-emailpass','wordpress'],
        invoice_staff: process.env.FEISHU_ADMIN_ONLY === 'true' ? [] : ['feishu'],
      },
    }
  },
  modules: [
    { resolve: '@medusajs/medusa/file', options: { providers: [mediaFileProvider()] } },
    { resolve: "./src/modules/staff-iam" },
    { resolve: "./src/modules/legacy-content" },
    { resolve: "./src/modules/sms-consent" },
    { resolve: "./src/modules/customization" },
    { resolve: "./src/modules/tracking" },
    { resolve: "./src/modules/landing" },
    { resolve: "./src/modules/category-page" },
    { resolve: "./src/modules/stories" },
    { resolve: "./src/modules/high-custom-pins" },
    { resolve: "./src/modules/customer-account" },
    { resolve: "./src/modules/storefront-checkout" },
    { resolve: "./src/modules/unified-payment" },
    { resolve: "@medusajs/medusa/auth", options: { providers: [
      { resolve: "@medusajs/medusa/auth-emailpass", id: "emailpass" },
      { resolve: "./src/modules/customer-emailpass", id: "customer-emailpass" },
      { resolve: "./src/modules/wordpress-auth", id: "wordpress" },
      ...(!iamEnabled() && process.env.FEISHU_ENABLED === 'true' ? [{ resolve: './src/modules/feishu-auth', id: 'feishu' }] : []),
    ] } },
    { resolve: "@medusajs/medusa/payment", options: { providers } },
    ...(process.env.REDIS_URL ? [
      { resolve: "@medusajs/medusa/event-bus-redis", options: { redisUrl: process.env.REDIS_URL, queueName: "d4u-medusa-events" } },
      { resolve: "@medusajs/medusa/workflow-engine-redis", options: { redis: { redisUrl: process.env.REDIS_URL, queueName: "d4u-medusa-workflows", jobQueueName: "d4u-medusa-jobs" } } },
      { resolve: "@medusajs/medusa/locking", options: { providers: [{ resolve: "@medusajs/medusa/locking-redis", id: "redis", is_default: true, options: { redisUrl: process.env.REDIS_URL, namespace: "d4u-medusa-lock:" } }] } },
    ] : []),
  ],
})
