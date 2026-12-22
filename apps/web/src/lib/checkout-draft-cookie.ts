// The browser sends this cookie only on dedicated draft requests, including
// calls made by a /payit page. Auth responses can expire it even from /account.
export const DRAFT_COOKIE = '__Secure-d4u_checkout_draft_v1'
export const DRAFT_TTL_SECONDS = 900

export function draftCookie(value: string): string {
  return DRAFT_COOKIE + '=' + value + '; Path=/pay/api/checkout-draft; Max-Age=' +
    (value ? DRAFT_TTL_SECONDS : 0) + '; HttpOnly; Secure; SameSite=Lax'
}

// Also covers an account change in a different tab while the payer is away
// at a provider, when no checkout component is listening for session events.
export function clearDraftOnAuthChange(response: Response): Response {
  if (response.headers.getSetCookie().some(header => header.startsWith('d4u_cust_at='))) {
    response.headers.append('Set-Cookie', draftCookie(''))
  }
  return response
}
