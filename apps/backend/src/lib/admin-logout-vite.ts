// Both dashboard menus unmount when selected, so their per-call mutation
// callbacks can be lost before the session deletion finishes.
export function adminLogoutPlugin() {
  const handler = /await logoutMutation\(void 0, \{\s*onSuccess: \(\) => \{\s*queryClient\.clear\(\);\s*navigate\("\/login"\);\s*\}\s*\}\);/g
  let handlersPatched = 0

  return {
    name: 'd4u-admin-logout',
    enforce: 'pre' as const,
    transform(source: string, id: string) {
      if (!/\/@medusajs\/dashboard\/dist\/chunk-[^/]+\.mjs$/.test(id.replace(/\\/g, '/'))) return
      if (!source.includes('logoutMutation(void 0,')) return

      const updated = source.replace(handler, () => {
        handlersPatched++
        return 'await logoutMutation();\n    queryClient.clear();\n    navigate("/login", { replace: true });'
      })
      if (updated !== source) return updated
    },
    buildEnd(error?: Error) {
      if (!error && handlersPatched !== 2) throw new Error('Review the pinned Medusa dashboard logout handlers before publishing.')
    },
  }
}
