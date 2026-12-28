// Allow only gateway references, never callback URLs or provider-supplied status.
export const checkoutReturnToken = /^rt_[A-Za-z0-9_-]{43}$/
export const checkoutProviderToken = /^[A-Za-z0-9_-]{1,128}$/

export function embeddedCheckoutReturn(ref: string, backUrl?: string) {
  const path = '/checkout/return?ref=' + encodeURIComponent(ref)
  if (!backUrl) return path
  try {
    const params = new URL(backUrl).searchParams
    const rt = params.get('rt')
    if (params.get('ref') === ref && rt && checkoutReturnToken.test(rt)) return path + '&rt=' + rt
  } catch { /* Older forms only had a browser-bound reference. */ }
  return path
}
