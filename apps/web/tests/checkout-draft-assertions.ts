import assert from 'node:assert/strict'
import type { Page } from 'playwright'

// Read the merchant's real storage between the two document navigations,
// without running checkout JS, consuming a draft or visiting a live PSP.
export async function inspectDraft(page: Page, origin: string, privateValues: RegExp) {
  const url = origin + '/test-storage-464'
  await page.route(url, route => route.fulfill({ contentType: 'text/html', body: 'Storage check' }))
  await page.goto(url)
  const storage = await page.evaluate(() => ({
    session: Object.entries(sessionStorage), local: Object.entries(localStorage),
    index: JSON.parse(sessionStorage.getItem('d4u_checkout_draft_v1') || 'null'),
    visibleCookies: document.cookie,
  }))
  assert.deepEqual(Object.keys(storage.index).sort(), ['exp', 'nonce'])
  assert.match(storage.index.nonce, /^[A-Za-z0-9_-]{43}$/)
  assert.ok(storage.index.exp > Date.now() && storage.index.exp <= Date.now() + 900000)
  assert.doesNotMatch(JSON.stringify(storage), privateValues)
  assert.doesNotMatch(storage.visibleCookies, /checkout_draft/)
  assert.doesNotMatch(JSON.stringify(storage.local), /checkout_draft/)
  return storage.index
}
