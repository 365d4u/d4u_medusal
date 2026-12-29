import { fileURLToPath } from 'node:url'
import { defineConfig } from 'astro/config'
import react from '@astrojs/react'
import tailwindcss from '@tailwindcss/vite'

const lpZodEntry = fileURLToPath(new URL('./node_modules/zod/index.js', import.meta.url))

export default defineConfig({
  site: 'https://www.365d4u.com',
  base: '/lp',
  trailingSlash: 'ignore',
  output: 'static',
  outDir: './dist/lp',
  integrations: [react()],
  vite: {
    plugins: [
      tailwindcss(),
      {
        name: 'd4u-contracts-zod',
        enforce: 'pre',
        // In Cloudflare Workers Builds (root_directory="/apps/lp"), only apps/lp installs
        // node_modules. Resolve `zod` for shared packages/contracts imports from apps/lp
        // without overriding Astro's own nested zod v3 dependency.
        resolveId(source, importer) {
          if (source === 'zod' && importer && /[\\/]packages[\\/]contracts[\\/]/.test(importer)) {
            return lpZodEntry
          }
          return null
        },
      },
    ],
  },
})
