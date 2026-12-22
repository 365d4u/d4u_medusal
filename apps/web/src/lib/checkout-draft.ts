import { ADDRESS_FIELD_ORDER, type CheckoutAddressShape } from './checkout-validation.ts'

type Kind = 'card' | 'invoice'
export interface CheckoutDraft {
  email: string
  shipping: CheckoutAddressShape
  sameAddress: boolean
  billing?: CheckoutAddressShape
}

type Index = { nonce: string; exp: number }
const KEY = 'd4u_checkout_draft_v1'
const PATH = '/pay/api/checkout-draft'
let expiryTimer: ReturnType<typeof setTimeout> | undefined

// Never serialize component state, form elements, payment or SDK responses.
function address(input: CheckoutAddressShape) {
  return Object.fromEntries(ADDRESS_FIELD_ORDER.map(key => [key, input[key]]))
}

async function post(body: object, timeout: number) {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), timeout)
  try {
    const res = await fetch(PATH, {
      method: 'POST', mode: 'same-origin', credentials: 'same-origin', redirect: 'error',
      headers: { 'Content-Type': 'application/json' }, cache: 'no-store',
      body: JSON.stringify(body), signal: controller.signal, keepalive: true,
    })
    return res.status === 200 ? await res.json() : null
  } catch {
    // Optional recovery must never prevent or replay a payment.
    return null
  } finally {
    clearTimeout(timer)
  }
}

function index(): Index | null {
  try {
    const value = JSON.parse(window.sessionStorage.getItem(KEY) || 'null')
    if (typeof value?.nonce === 'string' && /^[A-Za-z0-9_-]{43}$/.test(value.nonce) &&
        Number.isSafeInteger(value.exp)) return { nonce: value.nonce, exp: value.exp }
  } catch { /* restricted WebView */ }
  return null
}

function forget() {
  clearTimeout(expiryTimer)
  try { window.sessionStorage.removeItem(KEY) } catch { /* storage unavailable */ }
}

function discard(nonce: string) {
  void post({ action: 'discard', nonce }, 3000)
}

export function clearCheckoutDraft() {
  const current = index()
  if (!current) return
  forget()
  discard(current.nonce)
}

export async function saveCheckoutDraft(
  kind: Kind, target: string, form: CheckoutDraft, stillCurrent: () => boolean
) {
  try {
    // Save replaces the previous grant server-side. A concurrent discard
    // response could otherwise expire the replacement cookie.
    forget()
    // An opener may give a new window a copy of the originating tab's storage.
    if (window.opener || !window.sessionStorage || !stillCurrent()) return
    const result = await post({
      action: 'save', kind, target,
      contact: {
        email: form.email, shipping: address(form.shipping), sameAddress: form.sameAddress,
        ...(!form.sameAddress && form.billing && { billing: address(form.billing) }),
      },
    }, 1500)
    if (typeof result?.nonce !== 'string' || !/^[A-Za-z0-9_-]{43}$/.test(result.nonce) ||
        !Number.isSafeInteger(result.exp)) return
    const { nonce, exp } = result
    if (!stillCurrent() || exp <= Date.now()) return discard(nonce)
    try {
      window.sessionStorage.setItem(KEY, JSON.stringify({ nonce, exp }))
      expiryTimer = setTimeout(() => {
        if (index()?.nonce === nonce) clearCheckoutDraft()
      }, Math.min(900000, exp - Date.now()))
    } catch { discard(nonce) }
  } catch { /* fail closed without blocking the gateway */ }
}

// Call only during initial hydration, behind each page's verified payment
// state and operation lock. Remove the index before the first async boundary.
export async function takeCheckoutDraft(kind: Kind, target: string): Promise<CheckoutDraft | null> {
  const current = index()
  if (!current) return null
  forget()
  if (window.opener) return null
  if (Date.now() >= current.exp) {
    discard(current.nonce)
    return null
  }
  const result = await post({ action: 'restore', kind, target, nonce: current.nonce }, 3500)
  if (!result || Date.now() >= current.exp || typeof result.email !== 'string' ||
      !result.shipping || (!result.sameAddress && !result.billing)) return null
  return result
}
