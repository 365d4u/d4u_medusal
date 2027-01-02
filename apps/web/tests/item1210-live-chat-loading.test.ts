import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test, type TestContext } from 'node:test'
import { setImmediate as settle } from 'node:timers/promises'
import ts from 'typescript'
import * as contracts from '@d4u/contracts/live-chat'
import * as chat from '../src/lib/live-chat/index.ts'
import { consumeNoticeHandoff, hasPendingNoticeHandoff, rememberNoticeHandoff } from '../src/lib/chat-notice.ts'
import type { useOmniChat } from '../src/hooks/useOmniChat.ts'

const session = (token: string) => Response.json({
  enabled: true, token, expires_at: new Date(Date.now() + 600_000).toISOString(),
  chat_api_base_url: 'https://chat.example.test',
})
const bootstrap = () => Response.json({
  channels: ['instagram'], realtime: true, unreadCount: 2, attribution: true,
  uploads: { mimeTypes: [], maxAttachments: 5, maxBytes: 1024 },
})
const page = (id: string) => Response.json({
  messages: [{
    id, channel: 'instagram', direction: 'outbound', senderRole: 'support',
    senderDisplayName: 'Support', kind: 'text', text: id, attachments: [], context: null,
    deliveryStatus: 'sent', occurredAt: '2026-01-01T00:00:00Z', sequenceId: '42',
  }],
  hasMore: true,
})

// Run the real hook and HTTP client without a DOM. Keep hook slots across explicit
// renders, including dependency changes and cleanup, and drive SSE via its callbacks.
const { outputText } = ts.transpileModule(
  readFileSync(new URL('../src/hooks/useOmniChat.ts', import.meta.url), 'utf8'),
  { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }
)
function mountChat(t: TestContext, fetchApi: typeof fetch) {
  const manager = new chat.LiveChatTokenManager({
    fetchImpl: (url, init) => url === '/account/api/chat-session' ? Promise.resolve(session('token')) : fetchApi(url, init),
  })
  let stream!: Parameters<typeof chat.consumeChatEventStream>[1]
  const slots: unknown[] = []
  const cleanups = new Map<number, void | (() => void)>()
  let index = 0
  const effects: (() => void)[] = []
  function memo<T>(create: () => T, deps: unknown[]): T {
    const i = index++
    const prev = slots[i] as { deps: unknown[]; value: T } | undefined
    if (prev && deps.every((d, j) => Object.is(d, prev.deps[j]))) return prev.value
    const value = create()
    slots[i] = { deps, value }
    return value
  }
  const react = {
    useState(initial: unknown) {
      const i = index++
      if (!(i in slots)) slots[i] = typeof initial === 'function' ? initial() : initial
      return [slots[i], (v: unknown) => { slots[i] = typeof v === 'function' ? v(slots[i]) : v }]
    },
    useRef: (current: unknown) => memo(() => ({ current }), []),
    useCallback: (fn: unknown, deps: unknown[]) => memo(() => fn, deps),
    useEffect(fn: () => void | (() => void), deps: unknown[]) {
      const i = index
      memo(() => effects.push(() => {
        cleanups.get(i)?.()
        cleanups.set(i, fn())
      }), deps)
    },
  }
  const modules: Record<string, unknown> = {
    react, '@d4u/contracts/live-chat': contracts,
    '@/lib/live-chat': {
      ...chat,
      consumeChatEventStream: (_: unknown, options: typeof stream) => {
        stream = options
        stream.onOpen?.()
        return new Promise<void>(() => {})
      },
    },
  }
  const hook = {} as { useOmniChat: typeof useOmniChat }
  new Function('require', 'exports', outputText)((name: string) => modules[name], hook)
  const render = () => {
    index = 0
    const result = hook.useOmniChat({ enabled: true, tokenManager: manager })
    effects.splice(0).forEach(effect => effect())
    return result
  }
  t.after(() => { for (const cleanup of cleanups.values()) cleanup?.() })
  assert.equal(render().loading, true)
  return { render, manager, reconnect: () => stream.onOpen?.() }
}

for (const mode of ['failed', 'timeout']) {
  test('successful messages paint independently of bootstrap ' + mode, async t => {
    t.mock.timers.enable({ apis: ['setTimeout'] })
    let signal: AbortSignal | null | undefined
    const late = Promise.withResolvers<Response>()
    const { render, manager } = mountChat(t, async (url, init) => {
      if (String(url).includes('/messages')) return page('history')
      signal = init?.signal
      return mode === 'failed' ? new Response(null, { status: 503 }) : late.promise
    })
    await settle()
    const state = render()
    assert.equal(state.loading, false)
    assert.equal(state.error, null)
    assert.deepEqual(state.messages.map(m => m.id), ['history'])
    assert.equal(state.hasMore, true)
    t.mock.timers.tick(8_000)
    if (mode === 'timeout') assert.equal(signal?.aborted, true)
    late.resolve(bootstrap())
    await settle()
    assert.equal(render().unreadCount, 0)
    assert.equal(manager.attributionEnabled, false)
    assert.deepEqual(chat.getWarmChannelSnapshot(manager, 'all')?.messages.map(m => m.id), ['history'])
  })
}

test('silent reconnect takes over initial loading, rejects late callbacks, and keeps confirmed history', async t => {
  const slow = Promise.withResolvers<Response>()
  const second = Promise.withResolvers<Response>()
  let calls = 0
  const { render, manager, reconnect } = mountChat(t, async url => {
    if (String(url).includes('/bootstrap')) return bootstrap()
    return ++calls === 1 ? slow.promise : second.promise
  })
  await settle()
  reconnect()
  await settle()
  assert.equal(render().loading, true)
  second.resolve(page('current'))
  await settle()
  assert.equal(render().loading, false)
  slow.resolve(page('stale'))
  await settle()
  assert.deepEqual(render().messages.map(m => m.id), ['current'])
  assert.deepEqual(chat.getWarmChannelSnapshot(manager, 'all')?.messages.map(m => m.id), ['current'])
})

test('a stalled reconnect releases the first spinner and never caches an empty error page', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const { render, manager, reconnect } = mountChat(t, async url =>
    String(url).includes('/bootstrap') ? bootstrap() : new Promise<Response>(() => {}))
  await settle()
  reconnect()
  await settle()
  t.mock.timers.tick(10_000)
  reconnect()
  await settle()
  t.mock.timers.tick(5_000)
  await settle()
  const state = render()
  assert.equal(state.loading, false)
  assert.ok(state.error)
  assert.equal(chat.getWarmChannelSnapshot(manager, 'all'), null)
})

test('channel failure and session invalidation cannot seed empty or stale warm history', async t => {
  const slow = Promise.withResolvers<Response>()
  const { render, manager } = mountChat(t, async url => {
    if (String(url).includes('/bootstrap')) return bootstrap()
    if (String(url).includes('channel=instagram')) return new Response(null, { status: 503 })
    return slow.promise
  })
  await settle()
  render().setChannel('instagram')
  render()
  await settle()
  assert.ok(render().error)
  assert.equal(chat.getWarmChannelSnapshot(manager, 'instagram'), null)
  render().setChannel('all')
  render()
  await settle()
  manager.clear()
  slow.resolve(page('previous-account'))
  await settle()
  assert.equal(render().loading, false)
  assert.deepEqual(render().messages, [])
  assert.equal(chat.getLiveChatWarmSnapshot(manager), null)
})

for (const delayed of [false, true]) {
  test('three 401s share one refresh without aborting a sibling, late 401 = ' + delayed, async () => {
    const refresh = Promise.withResolvers<Response>()
    const late = Promise.withResolvers<Response>()
    const tokens: string[] = []
    let sessions = 0
    let aborted = 0
    const expired = () => Response.json({ code: 'REFRESH_SESSION' }, { status: 401 })
    const manager = new chat.LiveChatTokenManager({ fetchImpl: async (url, init) => {
      if (url === '/account/api/chat-session') {
        init?.signal?.addEventListener('abort', () => { aborted++ })
        return ++sessions === 1 ? session('old') : refresh.promise
      }
      const auth = new Headers(init?.headers).get('authorization')!
      tokens.push(auth)
      if (auth === 'Bearer new') return Response.json({ ok: true })
      return delayed && String(url).endsWith('/stream') ? late.promise : expired()
    } })
    const [a, b, c] = ['/bootstrap', '/messages', '/stream'].map(path => manager.fetchAuthorized(path))
    await settle()
    refresh.resolve(session('new'))
    await Promise.all([a, b])
    late.resolve(expired())
    assert.deepEqual((await Promise.all([a, b, c])).map(r => r.status), [200, 200, 200])
    assert.deepEqual(tokens, [...Array(3).fill('Bearer old'), ...Array(3).fill('Bearer new')])
    assert.equal(sessions, 2)
    assert.equal(aborted, 0)
    assert.equal(manager.currentGeneration, 0)
  })
}

test('throwing WebView storage getters allow account chat and degrade optional hints', async t => {
  const previous = Object.getOwnPropertyDescriptor(globalThis, 'window')
  const blocked = () => { throw new DOMException('Blocked', 'SecurityError') }
  const webview = Object.defineProperties(new EventTarget(), {
    localStorage: { get: blocked }, sessionStorage: { get: blocked },
  })
  Object.defineProperty(globalThis, 'window', { configurable: true, value: webview })
  t.after(() => {
    if (previous) Object.defineProperty(globalThis, 'window', previous)
    else Reflect.deleteProperty(globalThis, 'window')
  })
  chat.setLiveChatAuthHint(true)
  chat.setLiveChatEligibilityHint(false)
  assert.equal(chat.readLiveChatAuthHint(), false)
  assert.equal(chat.readLiveChatEligibilityHint(), null)
  assert.equal(chat.lookupCachedProductContext('product'), null)
  assert.equal(rememberNoticeHandoff('notice'), false)
  assert.equal(hasPendingNoticeHandoff(), false)
  assert.equal(consumeNoticeHandoff(), null)
  chat.markMoreChannelsTooltipSeen()
  assert.equal(chat.hasSeenMoreChannelsTooltip(), true)
  const { render } = mountChat(t, async url => String(url).includes('/bootstrap') ? bootstrap() : page('history'))
  await settle()
  assert.equal(render().messages[0]?.id, 'history')
  assert.equal(render().loading, false)
})

test('read fallback requires half the row inside both scroller and viewport', () => {
  const rect = (x: number, y: number, width = 100, height = 100) =>
    ({ left: x, top: y, right: x + width, bottom: y + height, width, height }) as DOMRectReadOnly
  const rows = new Map([
    ['half', rect(0, 0)], ['overscan', rect(0, -1)], ['offscreen', rect(0, 151)],
    ['clipped', rect(-40, 120)], ['hidden', rect(0, 100, 0)],
  ].map(([id, box]) => [id as string, { getBoundingClientRect: () => box as DOMRect }]))
  const visible = chat.visibleChatRows(rows, rect(0, 50, 100, 300), { innerWidth: 100, innerHeight: 200 })
  assert.deepEqual([...visible], ['half'])
})
