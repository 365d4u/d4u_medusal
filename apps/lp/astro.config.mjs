import { defineConfig } from 'astro/config'
import react from '@astrojs/react'
import tailwindcss from '@tailwindcss/vite'

export default defineConfig({
  site: 'https://www.365d4u.com',
  base: '/lp',
  trailingSlash: 'ignore',
  output: 'static',
  outDir: './dist/lp',
  integrations: [react()],
  vite: {
    plugins: [tailwindcss()],
  },
})
