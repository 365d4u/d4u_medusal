// AUTO-GENERATED from packages/*/src — DO NOT EDIT DIRECTLY
export const CATALOG_CLI_VERSION_HEADER = 'x-d4u-cli-version'

// Only stable, unprefixed releases can satisfy the catalog API minimum.
export function isCatalogCliVersion(value: unknown): value is string {
  return typeof value === 'string' && /^(?:0|[1-9]\d*)(?:\.(?:0|[1-9]\d*)){2}$/.test(value)
}

export function compareSemver(a: unknown, b: unknown): number {
  if (!isCatalogCliVersion(a)) return isCatalogCliVersion(b) ? -1 : 0
  if (!isCatalogCliVersion(b)) return 1
  const left = a.split('.'), right = b.split('.')
  for (let i = 0; i < 3; i++) {
    const x = left[i], y = right[i]
    if (x !== y) return x.length === y.length ? (x < y ? -1 : 1) : Math.sign(x.length - y.length)
  }
  return 0
}
