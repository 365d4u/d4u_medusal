/// <reference types="astro/client" />

interface ImportMetaEnv {
  readonly PUBLIC_SITE_ORIGIN?: string
  readonly PUBLIC_TRACKING_CONFIG_URL?: string
  readonly PUBLIC_TRACKING_EVENTS_URL?: string
  readonly PUBLIC_TRACKING_ALLOWED_HOSTS?: string
  readonly PUBLIC_MEDUSA_BACKEND_URL?: string
  readonly PUBLIC_MEDUSA_PUBLISHABLE_KEY?: string
}

interface ImportMeta {
  readonly env: ImportMetaEnv
}
