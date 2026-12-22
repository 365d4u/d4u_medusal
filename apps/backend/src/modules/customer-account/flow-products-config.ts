function milliseconds(raw: string | undefined, fallback: number, min: number, max: number) {
  const value = raw?.trim() ? Number(raw) : NaN
  return Number.isFinite(value) ? Math.max(min, Math.min(max, Math.trunc(value))) : fallback
}

export function productsMode(): 'direct' | 'shadow' | 'mirror' {
  const mode = process.env.FLOW_PRODUCTS_MODE?.trim().toLowerCase()
  if (mode === undefined || mode === 'direct') return 'direct'
  if (mode === 'shadow' || mode === 'mirror') return mode
  console.warn('Invalid FLOW_PRODUCTS_MODE, using direct')
  return 'direct'
}

export function refreshEnabled() {
  const flag = process.env.FLOW_PRODUCTS_REFRESH_ENABLED?.trim().toLowerCase()
  return productsMode() === 'mirror' && (!flag || flag === 'true')
}

export const refreshInterval = () =>
  milliseconds(process.env.FLOW_PRODUCTS_REFRESH_STALE_MS, 900_000, 60_000, 86_400_000)

export const studioTimeout = () =>
  milliseconds(process.env.FLOW_STUDIO_TIMEOUT_MS, 10_000, 1000, 60_000)
