import { existsSync } from 'node:fs'
import { registerHooks } from 'node:module'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const WEB_SRC_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../src')
const CONTRACTS_SRC_DIR = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '../../../packages/contracts/src'
)

// Allows Node `--experimental-strip-types` tests in `apps/web` to load
// `@/*`, `@d4u/contracts/*`, and extensionless relative TypeScript imports
// inside `packages/contracts/src/*` (matching `tsconfig.json` `moduleResolution: "bundler"`).
registerHooks({
  resolve(specifier, context, nextResolve) {
    // Contracts live outside apps/web. Resolve their validator from the web install.
    if (specifier === 'zod') {
      return nextResolve(specifier, { ...context, parentURL: import.meta.url })
    }
    if (specifier === 'next/server') {
      return nextResolve('next/server.js', context)
    }
    if (specifier === '@d4u/contracts') {
      const candidate = path.join(CONTRACTS_SRC_DIR, 'index.ts')
      if (existsSync(candidate)) {
        return nextResolve(pathToFileURL(candidate).href, context)
      }
    }
    if (specifier.startsWith('@d4u/contracts/')) {
      const rel = specifier.slice('@d4u/contracts/'.length)
      const candidates = [
        path.join(CONTRACTS_SRC_DIR, `${rel}.ts`),
        path.join(CONTRACTS_SRC_DIR, rel, 'index.ts'),
      ]
      for (const candidate of candidates) {
        if (existsSync(candidate)) {
          return nextResolve(pathToFileURL(candidate).href, context)
        }
      }
    }
    if (specifier.startsWith('@/')) {
      const rel = specifier.slice(2)
      const candidates = [
        path.join(WEB_SRC_DIR, `${rel}.ts`),
        path.join(WEB_SRC_DIR, `${rel}.tsx`),
        path.join(WEB_SRC_DIR, rel, 'index.ts'),
      ]
      for (const candidate of candidates) {
        if (existsSync(candidate)) {
          return nextResolve(pathToFileURL(candidate).href, context)
        }
      }
    }
    try {
      return nextResolve(specifier, context)
    } catch (err) {
      if (
        err &&
        typeof err === 'object' &&
        'code' in err &&
        err.code === 'ERR_MODULE_NOT_FOUND' &&
        (specifier.startsWith('./') || specifier.startsWith('../')) &&
        !/\.[a-z0-9]+$/i.test(specifier) &&
        context.parentURL
      ) {
        const candidate = new URL(`${specifier}.ts`, context.parentURL)
        if (existsSync(fileURLToPath(candidate))) {
          return nextResolve(candidate.href, context)
        }
      }
      throw err
    }
  },
})
