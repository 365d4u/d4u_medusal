import { build } from 'esbuild'
import { cpSync, rmSync } from 'node:fs'
import { resolve } from 'node:path'
import { isBuiltin } from 'node:module'
import runtime from '../worker-runtime/package.json' with { type: 'json' }

const outdir = 'dist/worker'
const external = Object.keys(runtime.dependencies)
rmSync(outdir, { recursive: true, force: true })

// Keep the existing lazy require boundaries, but expose only the read helpers
// consumed there. Otherwise CommonJS retains every checkout workflow export.
const workerBoundary = {
  name: 'worker-boundary',
  setup(builder) {
    builder.onResolve({ filter: /\/(invoices|notice-guest)$/ }, args => {
      if (args.kind === 'require-call') return {
        path: resolve(args.resolveDir, args.path + '.ts'), namespace: 'worker-readers',
      }
    })
    builder.onLoad({ filter: /.*/, namespace: 'worker-readers' }, ({ path }) => {
      const names = path.endsWith('/invoices.ts')
        ? 'invoiceSharePath, invoiceOrder, invoiceView, invoiceOrderSnapshot' : 'verifyRemoteAnchor'
      return { contents: `export { ${names} } from ${JSON.stringify(path)}`, resolveDir: process.cwd() }
    })
    builder.onResolve({ filter: /\/(paypal\/service|order-center-native|invoice-mutations|store-management)$/ },
      args => ({ path: resolve(args.resolveDir, args.path + '.ts'), sideEffects: false }))
    builder.onLoad({ filter: /.*/, namespace: 'worker-values' }, () => ({
      contents: "export * from './scripts/worker-values'; export { Modules } from 'backend-only'",
      resolveDir: process.cwd(),
    }))
    builder.onResolve({ filter: /^backend-only$/ }, () => ({
      path: 'backend-only', external: true, sideEffects: false,
    }))
    builder.onResolve({ filter: /^(?:@medusajs\/|ioredis$)/ }, args => {
      if (args.path === '@medusajs/framework/zod') return builder.resolve('zod', {
        kind: args.kind, resolveDir: args.resolveDir,
      })
      if (args.path === '@medusajs/framework/utils' &&
          /\/(money-amount|payment-connections|store-management|invoices)\.ts$/.test(args.importer)) {
        return { path: 'values', namespace: 'worker-values' }
      }
      // Unused backend-only imports must disappear. Reject any surviving edge below.
      return { path: args.path, external: true, sideEffects: false }
    })
  },
}

const result = await build({
  entryPoints: ['src/worker/index.ts', 'src/worker/migrate.ts'],
  define: { WORKER_BUNDLE: 'true' },
  outdir, platform: 'node', target: 'node22', format: 'cjs', bundle: true,
  external, plugins: [workerBoundary], metafile: true, sourcemap: 'external',
  minify: true, keepNames: true, sourcesContent: false, logLevel: 'info',
})
for (const output of Object.values(result.metafile.outputs)) {
  for (const { path } of output.imports) {
    if (!isBuiltin(path) && !external.includes(path)) throw new Error('Unexpected worker import: ' + path)
  }
}
cpSync('src/db/migrations', outdir + '/migrations', { recursive: true })
