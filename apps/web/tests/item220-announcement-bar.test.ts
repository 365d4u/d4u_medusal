import assert from 'node:assert/strict'
import { execFile, spawn, type ChildProcess } from 'node:child_process'
import { once } from 'node:events'
import { cp, mkdir, mkdtemp, rm, symlink } from 'node:fs/promises'
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import path from 'node:path'
import { after, before, describe, it } from 'node:test'
import { promisify } from 'node:util'
import { chromium, type Browser, type Page } from 'playwright'
import { DEFAULT_TOP_ANNOUNCEMENT } from '../src/lib/storefront-api.ts'

const WEB_ROOT = path.resolve(import.meta.dirname, '..')
const TINY_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=',
  'base64'
)

interface RawTopAd {
  text: string
  link_url?: string | null
}

const MOCK_NAV_TREE = [
  {
    slug: 'full-custom',
    name: 'Full Custom',
    url: '/full-custom',
    children: [
      {
        name: 'Custom Pendants',
        slug: 'custom-pendants',
        children: [
          { name: 'Photo Pendants', slug: 'photo-pendants' },
          { name: 'Letter Pendants', slug: 'letter-pendants' },
        ],
      },
      {
        name: 'Custom Chains',
        slug: 'custom-chains',
        children: [{ name: 'Cuban Chains', slug: 'cuban-chains' }],
      },
    ],
  },
  {
    slug: 'semi-custom',
    name: 'Signature Designs',
    url: '/semi-custom',
    children: [],
  },
  {
    slug: 'ready-to-ship',
    name: 'Ready To Ship',
    url: '/ready-to-ship',
    children: [],
  },
]

async function stopProcess(proc: ChildProcess | undefined): Promise<void> {
  if (!proc?.pid || proc.exitCode !== null || proc.signalCode !== null) return
  const stopped = once(proc, 'exit')
  proc.kill('SIGTERM')
  const force = setTimeout(() => proc.kill('SIGKILL'), 5000)
  await stopped
  clearTimeout(force)
}

async function waitForNextOrigin(server: ChildProcess): Promise<string> {
  return await new Promise<string>((resolve, reject) => {
    let output = ''
    const timeout = setTimeout(() => reject(new Error(`Next start timeout:\n${output}`)), 20000)
    server.once('exit', () => {
      clearTimeout(timeout)
      reject(new Error(`Next exited early:\n${output}`))
    })
    server.once('error', (err) => {
      clearTimeout(timeout)
      reject(err)
    })
    server.stderr?.on('data', (chunk) => {
      output += chunk.toString()
    })
    server.stdout?.on('data', (chunk) => {
      output += chunk.toString()
      const local = output.match(/http:\/\/127\.0\.0\.1:\d+/)
      if (local && output.includes('Ready in')) {
        clearTimeout(timeout)
        resolve(local[0])
      }
    })
  })
}

describe('Item 220/221: Top announcement bar real-browser rendering, sticky behavior & interaction', () => {
  let workspace: string | undefined
  let appCwd = WEB_ROOT
  let upstream: Server | undefined
  let upstreamUrl = ''
  let browser: Browser | undefined
  let currentTopAds: RawTopAd[] = []
  let activeNextProc: ChildProcess | undefined

  const cli = path.join(WEB_ROOT, 'node_modules/next/dist/bin/next')

  before(async () => {
    upstream = createServer((req, res) => {
      const url = new URL(req.url ?? '/', 'http://127.0.0.1')
      res.setHeader('Content-Type', 'application/json')

      if (url.pathname === '/store/legacy') {
        const action = url.searchParams.get('action')
        if (action === 'top_ads') {
          res.end(JSON.stringify({ data: { top_ads: currentTopAds } }))
          return
        }
        if (action === 'category_tree_all') {
          res.end(JSON.stringify(MOCK_NAV_TREE))
          return
        }
        res.end(JSON.stringify({ data: {} }))
        return
      }

      if (url.pathname.startsWith('/store/catalog/')) {
        res.end(JSON.stringify({ products: [], count: 0, limit: 24, offset: 0, categories: [] }))
        return
      }

      res.statusCode = 404
      res.end(JSON.stringify({ message: 'Not found' }))
    })

    await new Promise<void>((resolve) => upstream!.listen(0, '127.0.0.1', () => resolve()))
    const addr = upstream.address() as AddressInfo
    upstreamUrl = `http://127.0.0.1:${addr.port}`

    workspace = await mkdtemp(path.join(WEB_ROOT, '.item220-'))
    appCwd = path.join(workspace, 'apps/web')
    await mkdir(appCwd, { recursive: true })
    await symlink(path.resolve(WEB_ROOT, '../../packages'), path.join(workspace, 'packages'), 'dir')
    for (const file of [
      'src',
      'public',
      'package.json',
      'next.config.ts',
      'postcss.config.mjs',
      'tsconfig.json',
    ]) {
      await cp(path.join(WEB_ROOT, file), path.join(appCwd, file), { recursive: true })
    }

    const buildEnv: NodeJS.ProcessEnv = {
      ...process.env,
      NODE_ENV: 'production',
      NEXT_TELEMETRY_DISABLED: '1',
      MEDUSA_BACKEND_URL: upstreamUrl,
      NEXT_PUBLIC_MEDUSA_BACKEND_URL: upstreamUrl,
      MEDUSA_PUBLISHABLE_KEY: 'pk_test_item220',
      NEXT_PUBLIC_MEDUSA_PUBLISHABLE_KEY: 'pk_test_item220',
    }
    await promisify(execFile)(process.execPath, [cli, 'build'], { cwd: appCwd, env: buildEnv })

    browser = await chromium.launch()
  })

  after(async () => {
    await stopProcess(activeNextProc)
    activeNextProc = undefined
    await browser?.close().catch(() => {})
    if (upstream) {
      await new Promise<void>((resolve) => upstream!.close(() => resolve()))
    }
    if (workspace) {
      await rm(workspace, { recursive: true, force: true })
    }
  })

  async function withScenario(
    topAds: RawTopAd[],
    run: (origin: string) => Promise<void>
  ): Promise<void> {
    await stopProcess(activeNextProc)
    activeNextProc = undefined
    currentTopAds = topAds

    // Clear Next.js fetch cache & ISR route-cache so each scenario renders live top_ads cleanly on both dynamic and ISR routes
    await rm(path.join(appCwd, '.next/cache/fetch-cache'), { recursive: true, force: true })
    await rm(path.join(appCwd, '.next/server/route-cache'), { recursive: true, force: true })

    const startEnv: NodeJS.ProcessEnv = {
      ...process.env,
      NODE_ENV: 'production',
      NEXT_TELEMETRY_DISABLED: '1',
      MEDUSA_BACKEND_URL: upstreamUrl,
      NEXT_PUBLIC_MEDUSA_BACKEND_URL: upstreamUrl,
      MEDUSA_PUBLISHABLE_KEY: 'pk_test_item220',
      NEXT_PUBLIC_MEDUSA_PUBLISHABLE_KEY: 'pk_test_item220',
    }
    const server = spawn(process.execPath, [cli, 'start', '-H', '127.0.0.1', '-p', '0'], {
      cwd: appCwd,
      env: startEnv,
    })
    activeNextProc = server
    const origin = await waitForNextOrigin(server)
    try {
      await run(origin)
    } finally {
      await stopProcess(server)
      if (activeNextProc === server) activeNextProc = undefined
    }
  }

  async function openPage(
    origin: string,
    viewport: { width: number; height: number }
  ): Promise<{ page: Page; errors: string[] }> {
    const page = await browser!.newPage({ baseURL: origin, viewport })
    page.setDefaultTimeout(8000)
    const errors: string[] = []
    page.on('pageerror', (err) => errors.push(err.message))
    await page.route('**/*', (route) => {
      const req = route.request()
      const url = new URL(req.url())
      if (url.origin !== origin) {
        if (req.resourceType() === 'image') {
          return route.fulfill({ status: 200, contentType: 'image/png', body: TINY_PNG })
        }
        return route.fulfill({ status: 204, body: '' })
      }
      return route.continue()
    })
    return { page, errors }
  }

  it('hides the entire announcement bar when backend top_ads is empty (0 DOM nodes)', async () => {
    await withScenario([], async (origin) => {
      for (const viewport of [
        { width: 1440, height: 900 },
        { width: 390, height: 844 },
      ]) {
        const { page, errors } = await openPage(origin, viewport)
        try {
          await page.goto('/search', { waitUntil: 'networkidle' })
          assert.equal(await page.getByTestId('top-announcement-bar').count(), 0)
          assert.equal(
            await page.locator('[role="region"][aria-label="Announcement"]').count(),
            0
          )

          const bodyText = await page.locator('body').innerText()
          assert.equal(
            bodyText.includes(DEFAULT_TOP_ANNOUNCEMENT),
            false,
            'Must never inject stale hardcoded fallback announcement copy when top_ads is empty'
          )

          const layout = await page.evaluate(() => {
            const header = document.querySelector('header')!
            const mainNav = document.querySelector('[data-testid="header-main-nav"]')!
            const headerRect = header.getBoundingClientRect()
            const mainNavRect = mainNav.getBoundingClientRect()
            const headerStyle = getComputedStyle(header)
            return {
              headerTop: Math.round(headerRect.top),
              mainNavTop: Math.round(mainNavRect.top),
              headerPosition: headerStyle.position,
              backdropFilter: headerStyle.backdropFilter,
              overflow: document.documentElement.scrollWidth - document.documentElement.clientWidth,
            }
          })
          assert.equal(layout.headerTop, 0)
          assert.equal(layout.mainNavTop, 0)
          assert.equal(layout.headerPosition, 'sticky')
          assert.equal(layout.backdropFilter, 'none')
          assert.ok(layout.overflow <= 0, `Expected 0 horizontal overflow, got ${layout.overflow}`)

          // Scroll down with empty top_ads: white main nav stays pinned at top=0 with zero announcement DOM
          const scrolledEmpty = await page.evaluate(() => {
            const spacer = document.createElement('div')
            spacer.style.height = '1400px'
            document.body.appendChild(spacer)
            window.scrollTo({ top: 450, behavior: 'instant' })
            const headerRect = document.querySelector('header')!.getBoundingClientRect()
            const mainNavRect = document
              .querySelector('[data-testid="header-main-nav"]')!
              .getBoundingClientRect()
            return {
              scrollY: window.scrollY,
              headerTop: Math.round(headerRect.top),
              mainNavTop: Math.round(mainNavRect.top),
            }
          })
          assert.ok(scrolledEmpty.scrollY >= 400)
          assert.equal(scrolledEmpty.headerTop, 0, 'White header must stay sticky at top=0 when top_ads is empty')
          assert.equal(scrolledEmpty.mainNavTop, 0, 'White main nav must stay pinned at top=0 when top_ads is empty')
          assert.equal(await page.getByTestId('top-announcement-bar').count(), 0)
          assert.deepEqual(errors, [])
        } finally {
          await page.close()
        }
      }
    })
  })

  it('renders a single linked announcement statically inside sticky header, staying pinned on scroll with arrow cue and mobile wrapping', async () => {
    const longCopy =
      'Spring Atelier Event — Free Insured Express Worldwide Delivery Plus Complimentary Care Kit On Orders Over $299'

    await withScenario([{ text: longCopy, link_url: '/shop?sale=flash' }], async (origin) => {
      // Desktop 1440x900
      {
        const { page, errors } = await openPage(origin, { width: 1440, height: 900 })
        try {
          await page.goto('/search', { waitUntil: 'networkidle' })

          const bar = page.getByTestId('top-announcement-bar')
          const link = page.getByTestId('top-announcement-link')
          const arrow = page.getByTestId('top-announcement-arrow')
          await bar.waitFor({ state: 'visible' })
          await link.waitFor({ state: 'visible' })
          await arrow.waitFor({ state: 'visible' })

          assert.equal(await link.getAttribute('href'), '/shop?sale=flash')
          assert.equal((await page.getByTestId('top-announcement-text').innerText()).trim(), longCopy)
          assert.equal(await page.getByRole('button', { name: 'Previous announcement' }).count(), 0)
          assert.equal(await page.getByRole('button', { name: 'Next announcement' }).count(), 0)

          const desktopMetrics = await page.evaluate(() => {
            const barEl = document.querySelector('[data-testid="top-announcement-bar"]')!
            const headerEl = document.querySelector('header')!
            const mainNavEl = document.querySelector('[data-testid="header-main-nav"]')!
            const linkEl = document.querySelector('[data-testid="top-announcement-link"]')!
            const barRect = barEl.getBoundingClientRect()
            const headerRect = headerEl.getBoundingClientRect()
            const mainNavRect = mainNavEl.getBoundingClientRect()
            const barStyle = getComputedStyle(barEl)
            const headerStyle = getComputedStyle(headerEl)
            const linkStyle = getComputedStyle(linkEl)
            return {
              insideHeader: headerEl.contains(barEl),
              headerPosition: headerStyle.position,
              barTop: Math.round(barRect.top),
              barBottom: Math.round(barRect.bottom),
              barHeight: Math.round(barRect.height),
              headerTop: Math.round(headerRect.top),
              headerHeight: Math.round(headerRect.height),
              mainNavTop: Math.round(mainNavRect.top),
              barBg: barStyle.backgroundColor,
              barBackdrop: barStyle.backdropFilter,
              headerBackdrop: headerStyle.backdropFilter,
              linkAnimation: linkStyle.animationName,
              hasSwapClass: linkEl.classList.contains('d4u-announcement-swap'),
              overflow: document.documentElement.scrollWidth - document.documentElement.clientWidth,
            }
          })

          assert.equal(desktopMetrics.insideHeader, true, 'Announcement bar must be inside sticky <header>')
          assert.equal(desktopMetrics.headerPosition, 'sticky')
          assert.equal(desktopMetrics.barTop, 0)
          assert.equal(desktopMetrics.headerTop, 0)
          assert.ok(
            desktopMetrics.barHeight >= 36 && desktopMetrics.barHeight <= 44,
            `Expected compact desktop strip height ~36px, got ${desktopMetrics.barHeight}px`
          )
          assert.ok(
            Math.abs(desktopMetrics.mainNavTop - desktopMetrics.barBottom) <= 1,
            `Expected white main nav flush below announcement bar (mainNavTop=${desktopMetrics.mainNavTop}, barBottom=${desktopMetrics.barBottom})`
          )
          assert.equal(desktopMetrics.barBg, 'rgb(17, 17, 17)')
          assert.equal(desktopMetrics.barBackdrop, 'none')
          assert.equal(desktopMetrics.headerBackdrop, 'none')
          assert.equal(desktopMetrics.linkAnimation, 'none', 'Single item must be 100% static with zero entrance animation')
          assert.equal(desktopMetrics.hasSwapClass, false)
          assert.ok(desktopMetrics.overflow <= 0, `Desktop horizontal overflow: ${desktopMetrics.overflow}`)

          // Verify Mega-Menu attaches flush below sticky header at top of page and stays within viewport
          const primaryCustomLink = page
            .getByLabel('Primary')
            .getByRole('link', { name: 'Custom', exact: true })
          await primaryCustomLink.hover()
          const megaMenu = page.getByTestId('desktop-mega-menu')
          await megaMenu.waitFor({ state: 'visible' })
          const topMegaMetrics = await page.evaluate(async () => {
            const megaEl = document.querySelector('[data-testid="desktop-mega-menu"]')!
            await Promise.all(megaEl.getAnimations().map((a) => a.finished.catch(() => {})))
            const headerRect = document.querySelector('header')!.getBoundingClientRect()
            const megaRect = megaEl.getBoundingClientRect()
            return {
              gap: Math.abs(megaRect.top - headerRect.bottom),
              bottom: Math.round(megaRect.bottom),
              viewportHeight: window.innerHeight,
            }
          })
          assert.ok(topMegaMetrics.gap <= 2, `Mega-menu should sit flush against header (gap=${topMegaMetrics.gap}px)`)
          assert.ok(
            topMegaMetrics.bottom <= topMegaMetrics.viewportHeight,
            `Mega-menu bottom (${topMegaMetrics.bottom}px) must not clip past viewport (${topMegaMetrics.viewportHeight}px)`
          )

          // Scroll down 450px: announcement bar and white main nav both stay pinned together at top=0
          await page.evaluate(() => {
            const spacer = document.createElement('div')
            spacer.style.height = '1400px'
            document.body.appendChild(spacer)
            window.scrollTo({ top: 450, behavior: 'instant' })
          })
          await page.waitForTimeout(50)

          const scrolledMetrics = await page.evaluate(() => {
            const barRect = document.querySelector('[data-testid="top-announcement-bar"]')!.getBoundingClientRect()
            const headerRect = document.querySelector('header')!.getBoundingClientRect()
            const mainNavRect = document
              .querySelector('[data-testid="header-main-nav"]')!
              .getBoundingClientRect()
            return {
              scrollY: window.scrollY,
              barTop: Math.round(barRect.top),
              barBottom: Math.round(barRect.bottom),
              headerTop: Math.round(headerRect.top),
              headerHeight: Math.round(headerRect.height),
              mainNavTop: Math.round(mainNavRect.top),
            }
          })
          assert.ok(scrolledMetrics.scrollY >= 400)
          assert.equal(scrolledMetrics.barTop, 0, 'Announcement bar must stay sticky at top=0 when scrolling')
          assert.equal(scrolledMetrics.headerTop, 0, 'Sticky header must stay pinned at top=0')
          assert.ok(
            Math.abs(scrolledMetrics.mainNavTop - scrolledMetrics.barBottom) <= 1,
            `White main nav must remain flush below announcement bar after scroll (mainNavTop=${scrolledMetrics.mainNavTop}, barBottom=${scrolledMetrics.barBottom})`
          )
          assert.equal(scrolledMetrics.headerHeight, desktopMetrics.headerHeight)

          // Mega-Menu still aligns flush below the sticky header after scrolling
          await primaryCustomLink.hover()
          await megaMenu.waitFor({ state: 'visible' })
          const scrolledMegaMetrics = await page.evaluate(async () => {
            const megaEl = document.querySelector('[data-testid="desktop-mega-menu"]')!
            await Promise.all(megaEl.getAnimations().map((a) => a.finished.catch(() => {})))
            const headerRect = document.querySelector('header')!.getBoundingClientRect()
            const megaRect = megaEl.getBoundingClientRect()
            return {
              gap: Math.abs(megaRect.top - headerRect.bottom),
              bottom: Math.round(megaRect.bottom),
              viewportHeight: window.innerHeight,
            }
          })
          assert.ok(
            scrolledMegaMetrics.gap <= 2,
            `Scrolled mega-menu gap should be <= 2px, got ${scrolledMegaMetrics.gap}px`
          )
          assert.ok(
            scrolledMegaMetrics.bottom <= scrolledMegaMetrics.viewportHeight,
            `Scrolled mega-menu bottom (${scrolledMegaMetrics.bottom}px) must not clip past viewport (${scrolledMegaMetrics.viewportHeight}px)`
          )
          assert.deepEqual(errors, [])
        } finally {
          await page.close()
        }
      }

      // Mobile 390x844: wraps cleanly with zero truncation & stays sticky on scroll with zero horizontal overflow
      {
        const { page, errors } = await openPage(origin, { width: 390, height: 844 })
        try {
          await page.goto('/search', { waitUntil: 'networkidle' })
          const bar = page.getByTestId('top-announcement-bar')
          await bar.waitFor({ state: 'visible' })

          const mobileMetrics = await page.evaluate(() => {
            const textEl = document.querySelector('[data-testid="top-announcement-text"]')!
            const barEl = document.querySelector('[data-testid="top-announcement-bar"]')!
            const headerEl = document.querySelector('header')!
            const textRect = textEl.getBoundingClientRect()
            const barRect = barEl.getBoundingClientRect()
            const textStyle = getComputedStyle(textEl)
            const lineHeight = Number.parseFloat(textStyle.lineHeight)
            return {
              insideHeader: headerEl.contains(barEl),
              text: textEl.textContent?.trim() ?? '',
              textHeight: textRect.height,
              lineHeight,
              whiteSpace: textStyle.whiteSpace,
              textOverflow: textStyle.textOverflow,
              textClippedHorizontally: textEl.scrollWidth > textEl.clientWidth + 1,
              barTop: Math.round(barRect.top),
              barHeight: Math.round(barRect.height),
              overflow: document.documentElement.scrollWidth - document.documentElement.clientWidth,
            }
          })

          assert.equal(mobileMetrics.insideHeader, true)
          assert.equal(mobileMetrics.barTop, 0)
          assert.equal(mobileMetrics.text, longCopy)
          assert.notEqual(mobileMetrics.whiteSpace, 'nowrap')
          assert.notEqual(mobileMetrics.textOverflow, 'ellipsis')
          assert.equal(mobileMetrics.textClippedHorizontally, false)
          assert.ok(
            mobileMetrics.textHeight > mobileMetrics.lineHeight * 1.4,
            `Expected long mobile copy to wrap across multiple lines (height=${mobileMetrics.textHeight}, lineHeight=${mobileMetrics.lineHeight})`
          )
          assert.ok(mobileMetrics.overflow <= 0, `Mobile 390x844 overflow: ${mobileMetrics.overflow}`)

          // Mobile scroll check: announcement bar and white header remain sticky together at top=0
          const mobileScrolled = await page.evaluate(() => {
            const spacer = document.createElement('div')
            spacer.style.height = '1400px'
            document.body.appendChild(spacer)
            window.scrollTo({ top: 450, behavior: 'instant' })
            const barRect = document.querySelector('[data-testid="top-announcement-bar"]')!.getBoundingClientRect()
            const headerRect = document.querySelector('header')!.getBoundingClientRect()
            const mainNavRect = document
              .querySelector('[data-testid="header-main-nav"]')!
              .getBoundingClientRect()
            return {
              scrollY: window.scrollY,
              barTop: Math.round(barRect.top),
              barBottom: Math.round(barRect.bottom),
              headerTop: Math.round(headerRect.top),
              mainNavTop: Math.round(mainNavRect.top),
            }
          })
          assert.ok(mobileScrolled.scrollY >= 400)
          assert.equal(mobileScrolled.barTop, 0, 'Mobile announcement bar must stay sticky at top=0')
          assert.equal(mobileScrolled.headerTop, 0, 'Mobile header must stay sticky at top=0')
          assert.ok(
            Math.abs(mobileScrolled.mainNavTop - mobileScrolled.barBottom) <= 1,
            `Mobile main nav must remain flush below announcement bar after scroll (mainNavTop=${mobileScrolled.mainNavTop}, barBottom=${mobileScrolled.barBottom})`
          )
          assert.deepEqual(errors, [])
        } finally {
          await page.close()
        }
      }
    })
  })

  it('renders a single unlinked announcement as plain static text without link or arrow', async () => {
    const plainCopy = 'Hand-Set VVS Moissanite & Solid 14K Gold — 1.5-Year Atelier Warranty'

    await withScenario([{ text: plainCopy, link_url: '' }], async (origin) => {
      const { page, errors } = await openPage(origin, { width: 1440, height: 900 })
      try {
        await page.goto('/search', { waitUntil: 'networkidle' })
        await page.getByTestId('top-announcement-bar').waitFor({ state: 'visible' })

        assert.equal(await page.getByTestId('top-announcement-link').count(), 0)
        assert.equal(await page.getByTestId('top-announcement-arrow').count(), 0)
        assert.equal(await page.getByRole('button', { name: 'Previous announcement' }).count(), 0)
        assert.equal(await page.getByRole('button', { name: 'Next announcement' }).count(), 0)

        const spanInfo = await page.evaluate(() => {
          const el = document.querySelector('[data-testid="top-announcement-text"]')!
          return {
            tagName: el.tagName,
            text: el.textContent?.trim() ?? '',
            animationName: getComputedStyle(el).animationName,
          }
        })
        assert.equal(spanInfo.tagName, 'SPAN')
        assert.equal(spanInfo.text, plainCopy)
        assert.equal(spanInfo.animationName, 'none')
        assert.deepEqual(errors, [])
      } finally {
        await page.close()
      }
    })
  })

  it('supports prev/next switching, hover pause, focus pause, auto-rotation, and zero overflow for multiple announcements', async () => {
    const ads: RawTopAd[] = [
      { text: 'Drop 01: Signature Chains Starting From $2xx', link_url: '/semi-custom/' },
      { text: 'Drop 02: Insured Worldwide Express Shipping Included', link_url: '' },
      { text: 'Drop 03: Limited Flash Sale Live Now', link_url: '/shop?sale=flash' },
    ]

    await withScenario(ads, async (origin) => {
      // Desktop interactive carousel verification
      {
        const { page, errors } = await openPage(origin, { width: 1440, height: 900 })
        try {
          await page.clock.install()
          await page.goto('/search', { waitUntil: 'networkidle' })

          const bar = page.getByTestId('top-announcement-bar')
          const prevBtn = page.getByRole('button', { name: 'Previous announcement' })
          const nextBtn = page.getByRole('button', { name: 'Next announcement' })

          await bar.waitFor({ state: 'visible' })
          await prevBtn.waitFor({ state: 'visible' })
          await nextBtn.waitFor({ state: 'visible' })

          // Initial paint: item 0, static (zero initial animation)
          assert.equal(await bar.getAttribute('data-announcement-count'), '3')
          assert.equal(await bar.getAttribute('data-announcement-index'), '0')
          assert.equal(
            (await page.getByTestId('top-announcement-text').innerText()).trim(),
            ads[0].text
          )
          assert.equal(
            await page.getByTestId('top-announcement-link').getAttribute('href'),
            '/product-category/high-custom'
          )
          const initialHasSwap = await page
            .getByTestId('top-announcement-link')
            .evaluate((el) => el.classList.contains('d4u-announcement-swap'))
          assert.equal(initialHasSwap, false, 'Initial multi-item render must stay static before first transition')

          // Hover pause: advancing clock 6s while hovered must NOT rotate
          await bar.hover()
          assert.equal(await bar.getAttribute('data-announcement-paused'), 'true')
          await page.clock.runFor(6000)
          assert.equal(await bar.getAttribute('data-announcement-index'), '0')

          // Leave hover: advancing clock 5.2s auto-rotates to item 1 (unlinked) with swap class
          await page.mouse.move(10, 400)
          assert.equal(await bar.getAttribute('data-announcement-paused'), 'false')
          await page.clock.runFor(5200)
          assert.equal(await bar.getAttribute('data-announcement-index'), '1')
          assert.equal(
            (await page.getByTestId('top-announcement-text').innerText()).trim(),
            ads[1].text
          )
          assert.equal(await page.getByTestId('top-announcement-link').count(), 0)
          assert.equal(await page.getByTestId('top-announcement-arrow').count(), 0)
          const swappedClass = await page
            .getByTestId('top-announcement-text')
            .evaluate((el) => el.classList.contains('d4u-announcement-swap'))
          assert.equal(swappedClass, true, 'Transition should apply gentle swap animation class')

          // Manual Next button -> item 2 (linked)
          await nextBtn.click()
          assert.equal(await bar.getAttribute('data-announcement-index'), '2')
          assert.equal(
            await page.getByTestId('top-announcement-link').getAttribute('href'),
            '/shop?sale=flash'
          )
          assert.equal(await page.getByTestId('top-announcement-arrow').count(), 1)

          // Focus pause: button is focused after click -> stays paused even after 6s
          await page.mouse.move(10, 400)
          assert.equal(await bar.getAttribute('data-announcement-paused'), 'true')
          await page.clock.runFor(6000)
          assert.equal(await bar.getAttribute('data-announcement-index'), '2')

          // Manual Previous button -> back to item 1, and another Previous -> item 0
          await prevBtn.click()
          assert.equal(await bar.getAttribute('data-announcement-index'), '1')
          await prevBtn.click()
          assert.equal(await bar.getAttribute('data-announcement-index'), '0')

          // Clicking Previous from item 0 wraps cleanly to item 2
          await prevBtn.click()
          assert.equal(await bar.getAttribute('data-announcement-index'), '2')

          // Blur focus out of announcement bar -> auto-rotation resumes cleanly to item 0
          await page.evaluate(() => {
            ;(document.activeElement as HTMLElement | null)?.blur()
          })
          await page.mouse.move(10, 400)
          assert.equal(await bar.getAttribute('data-announcement-paused'), 'false')
          await page.clock.runFor(5200)
          assert.equal(await bar.getAttribute('data-announcement-index'), '0')

          // Reduced-motion check: transition animation is disabled under prefers-reduced-motion: reduce
          await page.emulateMedia({ reducedMotion: 'reduce' })
          await nextBtn.click()
          assert.equal(await bar.getAttribute('data-announcement-index'), '1')
          const reducedAnim = await page
            .getByTestId('top-announcement-text')
            .evaluate((el) => getComputedStyle(el).animationName)
          assert.equal(
            reducedAnim,
            'none',
            'Swap animation must disable under prefers-reduced-motion: reduce'
          )

          assert.deepEqual(errors, [])
        } finally {
          await page.close()
        }
      }

      // Mobile 390x844 with multiple announcements: zero horizontal overflow and interactive controls
      {
        const { page, errors } = await openPage(origin, { width: 390, height: 844 })
        try {
          await page.goto('/search', { waitUntil: 'networkidle' })
          const bar = page.getByTestId('top-announcement-bar')
          await bar.waitFor({ state: 'visible' })
          await page.getByRole('button', { name: 'Next announcement' }).click()
          assert.equal(await bar.getAttribute('data-announcement-index'), '1')
          const overflow = await page.evaluate(
            () => document.documentElement.scrollWidth - document.documentElement.clientWidth
          )
          assert.ok(overflow <= 0, `Mobile multi-item horizontal overflow: ${overflow}`)
          assert.deepEqual(errors, [])
        } finally {
          await page.close()
        }
      }
    })
  })

  it('Item 223: syncs --d4u-header-height live and keeps /shipping-policy TOC sidebar & anchor headings unoccluded with and without announcement bar', async () => {
    const scenarios: Array<{ label: string; topAds: RawTopAd[] }> = [
      {
        label: 'with active sticky announcement bar',
        topAds: [
          {
            text: 'Spring Atelier Event — Free Insured Worldwide Delivery On Orders Over $299',
            link_url: '/shop?sale=flash',
          },
        ],
      },
      {
        label: 'without announcement bar (top_ads: [])',
        topAds: [],
      },
    ]

    const viewports = [
      { width: 1440, height: 900 },
      { width: 1280, height: 800 },
      { width: 1024, height: 800 },
    ]

    for (const scenario of scenarios) {
      await withScenario(scenario.topAds, async (origin) => {
        for (const viewport of viewports) {
          const { page, errors } = await openPage(origin, viewport)
          try {
            // Header measurement is the readiness signal for this layout test.
            // Background requests can continue after the header has hydrated.
            await page.goto('/shipping-policy', { waitUntil: 'domcontentloaded' })
            await page.locator('aside[aria-label="Table of contents"]').waitFor({ state: 'visible' })
            await page.waitForFunction(() => {
              const height = document.documentElement.style.getPropertyValue('--d4u-header-height')
              return parseFloat(height) > 0 && document.fonts.status === 'loaded'
            })

            if (scenario.topAds.length > 0) {
              assert.equal(
                await page.getByTestId('top-announcement-bar').count(),
                1,
                `Expected announcement bar visible on /shipping-policy (${scenario.label}, ${viewport.width}x${viewport.height})`
              )
            } else {
              assert.equal(
                await page.getByTestId('top-announcement-bar').count(),
                0,
                `Expected 0 announcement bar nodes on /shipping-policy (${scenario.label}, ${viewport.width}x${viewport.height})`
              )
            }

            // Scroll 600px so the sticky TOC sidebar engages against the sticky header
            await page.evaluate(() => {
              window.scrollTo({ top: 600, behavior: 'instant' })
            })
            await page.waitForTimeout(80)

            const scrollMetrics = await page.evaluate(() => {
              const header = document.querySelector('header')!
              const tocAside = document.querySelector('aside[aria-label="Table of contents"]')!
              const tocHeading = tocAside.querySelector('h2')!
              const headerRect = header.getBoundingClientRect()
              const tocRect = tocAside.getBoundingClientRect()
              const tocHeadingRect = tocHeading.getBoundingClientRect()
              const inlineCssVar = document.documentElement.style
                .getPropertyValue('--d4u-header-height')
                .trim()
              const computedCssVar = getComputedStyle(document.documentElement)
                .getPropertyValue('--d4u-header-height')
                .trim()
              return {
                scrollY: window.scrollY,
                headerHeightCeil: Math.ceil(headerRect.height),
                headerBottom: headerRect.bottom,
                tocTop: tocRect.top,
                tocBottom: tocRect.bottom,
                tocHeadingTop: tocHeadingRect.top,
                viewportHeight: window.innerHeight,
                inlineCssVar,
                computedCssVar,
              }
            })

            assert.ok(scrollMetrics.scrollY >= 500, `Expected page to scroll >= 500px, got ${scrollMetrics.scrollY}`)
            assert.equal(
              scrollMetrics.inlineCssVar,
              `${scrollMetrics.headerHeightCeil}px`,
              `Expected inline --d4u-header-height to match ceil(header.height) (${scenario.label}, ${viewport.width}x${viewport.height})`
            )
            assert.equal(
              scrollMetrics.computedCssVar,
              `${scrollMetrics.headerHeightCeil}px`,
              `Expected computed --d4u-header-height to match ceil(header.height) (${scenario.label}, ${viewport.width}x${viewport.height})`
            )
            assert.ok(
              scrollMetrics.tocTop >= scrollMetrics.headerBottom + 18,
              `TOC sidebar occluded (${scenario.label}, ${viewport.width}x${viewport.height}): tocTop=${scrollMetrics.tocTop.toFixed(1)}, headerBottom=${scrollMetrics.headerBottom.toFixed(1)}`
            )
            assert.ok(
              scrollMetrics.tocHeadingTop >= scrollMetrics.headerBottom + 18,
              `"On This Page" heading occluded (${scenario.label}, ${viewport.width}x${viewport.height}): headingTop=${scrollMetrics.tocHeadingTop.toFixed(1)}, headerBottom=${scrollMetrics.headerBottom.toFixed(1)}`
            )
            assert.ok(
              scrollMetrics.tocBottom <= scrollMetrics.viewportHeight,
              `TOC sidebar bottom (${scrollMetrics.tocBottom.toFixed(1)}) exceeded viewport (${scrollMetrics.viewportHeight})`
            )

            // Click TOC anchor "United States Shipping Rates" and verify section heading lands cleanly below sticky header
            await page
              .locator('aside[aria-label="Table of contents"] a[href="#us-shipping"]')
              .click()

            // Wait for smooth scroll animation to settle
            await page.waitForFunction(() => {
              const header = document.querySelector('header')
              const target = document.querySelector('#us-shipping h2')
              if (!header || !target) return false
              const headerRect = header.getBoundingClientRect()
              const targetRect = target.getBoundingClientRect()
              return targetRect.top >= headerRect.bottom + 12 && targetRect.top <= headerRect.bottom + 80
            })

            const anchorMetrics = await page.evaluate(() => {
              const header = document.querySelector('header')!
              const section = document.querySelector('#us-shipping')!
              const heading = section.querySelector('h2')!
              const headerRect = header.getBoundingClientRect()
              const sectionRect = section.getBoundingClientRect()
              const headingRect = heading.getBoundingClientRect()
              return {
                headerBottom: headerRect.bottom,
                sectionTop: sectionRect.top,
                headingTop: headingRect.top,
              }
            })

            assert.ok(
              anchorMetrics.headingTop >= anchorMetrics.headerBottom + 12,
              `Anchor heading occluded (${scenario.label}, ${viewport.width}x${viewport.height}): headingTop=${anchorMetrics.headingTop.toFixed(1)}, headerBottom=${anchorMetrics.headerBottom.toFixed(1)}`
            )
            assert.ok(
              anchorMetrics.sectionTop >= anchorMetrics.headerBottom + 12,
              `Anchor section occluded (${scenario.label}, ${viewport.width}x${viewport.height}): sectionTop=${anchorMetrics.sectionTop.toFixed(1)}, headerBottom=${anchorMetrics.headerBottom.toFixed(1)}`
            )

            // Verify live ResizeObserver sync across desktop lg (1024px) and compact tablet/mobile (768px < lg)
            if (viewport.width === 1440) {
              await page.setViewportSize({ width: 1024, height: 800 })
              await page.waitForFunction(() => {
                const header = document.querySelector('header')
                if (!header) return false
                const expected = `${Math.ceil(header.getBoundingClientRect().height)}px`
                return (
                  document.documentElement.style
                    .getPropertyValue('--d4u-header-height')
                    .trim() === expected
                )
              })
              const resizedLgMetrics = await page.evaluate(() => {
                const headerRect = document.querySelector('header')!.getBoundingClientRect()
                const tocRect = document
                  .querySelector('aside[aria-label="Table of contents"]')!
                  .getBoundingClientRect()
                return {
                  headerHeightCeil: Math.ceil(headerRect.height),
                  headerBottom: headerRect.bottom,
                  tocTop: tocRect.top,
                  cssVar: document.documentElement.style
                    .getPropertyValue('--d4u-header-height')
                    .trim(),
                }
              })
              assert.equal(resizedLgMetrics.cssVar, `${resizedLgMetrics.headerHeightCeil}px`)
              assert.ok(
                resizedLgMetrics.tocTop >= resizedLgMetrics.headerBottom + 18,
                `Resized lg TOC occluded: tocTop=${resizedLgMetrics.tocTop.toFixed(1)}, headerBottom=${resizedLgMetrics.headerBottom.toFixed(1)}`
              )

              // Shrink below lg (768px): main nav switches from 68px to 56px and ResizeObserver updates --d4u-header-height live
              await page.setViewportSize({ width: 768, height: 800 })
              await page.waitForFunction(
                (desktopHeight) => {
                  const header = document.querySelector('header')
                  if (!header) return false
                  const currentHeight = Math.ceil(header.getBoundingClientRect().height)
                  const cssVar = document.documentElement.style
                    .getPropertyValue('--d4u-header-height')
                    .trim()
                  return currentHeight < desktopHeight && cssVar === `${currentHeight}px`
                },
                scrollMetrics.headerHeightCeil
              )
              const resizedCompactMetrics = await page.evaluate(() => {
                const headerRect = document.querySelector('header')!.getBoundingClientRect()
                const mainNavRect = document
                  .querySelector('[data-testid="header-main-nav"]')!
                  .getBoundingClientRect()
                return {
                  headerHeightCeil: Math.ceil(headerRect.height),
                  mainNavHeight: mainNavRect.height,
                  cssVar: document.documentElement.style
                    .getPropertyValue('--d4u-header-height')
                    .trim(),
                }
              })
              assert.ok(
                resizedCompactMetrics.headerHeightCeil < scrollMetrics.headerHeightCeil,
                `Expected compact (< lg) header (${resizedCompactMetrics.headerHeightCeil}px) to be shorter than desktop header (${scrollMetrics.headerHeightCeil}px)`
              )
              assert.ok(
                Math.abs(resizedCompactMetrics.mainNavHeight - 56) <= 1,
                `Expected compact (< lg) main nav height ~56px, got ${resizedCompactMetrics.mainNavHeight}px`
              )
              assert.equal(resizedCompactMetrics.cssVar, `${resizedCompactMetrics.headerHeightCeil}px`)
            }

            assert.deepEqual(errors, [])
          } finally {
            await page.close()
          }
        }
      })
    }
  })

  it('Item 230: enforces 68px desktop / 56px mobile header proportions, exact nav centering, zero overflow, and zero backdrop-blur', async () => {
    const conciseAd: RawTopAd[] = [
      {
        text: 'Free Insured Express Shipping Over $299',
        link_url: '/shop?sale=flash',
      },
    ]

    await withScenario(conciseAd, async (origin) => {
      // Desktop 1440x900 and 1280x800
      for (const viewport of [
        { width: 1440, height: 900 },
        { width: 1280, height: 800 },
      ]) {
        const { page, errors } = await openPage(origin, viewport)
        try {
          await page.goto('/shipping-policy', { waitUntil: 'networkidle' })
          await page.getByTestId('header-main-nav').waitFor({ state: 'visible' })
          await page.locator('aside[aria-label="Table of contents"]').waitFor({ state: 'visible' })

          await page.evaluate(() => {
            window.scrollTo({ top: 600, behavior: 'instant' })
          })
          await page.waitForTimeout(80)

          const metrics = await page.evaluate(() => {
            const header = document.querySelector('header')!
            const mainNav = document.querySelector('[data-testid="header-main-nav"]')!
            const primaryNav = document.querySelector('nav[aria-label="Primary"]')!
            const primaryList = primaryNav.querySelector('ul')!
            const tocAside = document.querySelector('aside[aria-label="Table of contents"]')!
            const tocHeading = tocAside.querySelector('h2')!

            const headerRect = header.getBoundingClientRect()
            const mainNavRect = mainNav.getBoundingClientRect()
            const navRect = primaryNav.getBoundingClientRect()
            const listRect = primaryList.getBoundingClientRect()
            const tocRect = tocAside.getBoundingClientRect()
            const tocHeadingRect = tocHeading.getBoundingClientRect()

            const viewportCenter = window.innerWidth / 2
            const navCenter = navRect.left + navRect.width / 2
            const listCenter = listRect.left + listRect.width / 2

            return {
              mainNavHeight: mainNavRect.height,
              headerHeight: headerRect.height,
              headerBottom: headerRect.bottom,
              navCenterDelta: Math.abs(navCenter - viewportCenter),
              listCenterDelta: Math.abs(listCenter - viewportCenter),
              tocGap: tocRect.top - headerRect.bottom,
              tocHeadingGap: tocHeadingRect.top - headerRect.bottom,
              headerBackdrop: getComputedStyle(header).backdropFilter,
              mainNavBackdrop: getComputedStyle(mainNav).backdropFilter,
              overflow: document.documentElement.scrollWidth - document.documentElement.clientWidth,
            }
          })

          assert.ok(
            Math.abs(metrics.mainNavHeight - 68) <= 1,
            `Expected desktop (${viewport.width}x${viewport.height}) white main nav height 68px (±1px), got ${metrics.mainNavHeight}px`
          )
          assert.ok(
            metrics.headerHeight <= 108,
            `Expected desktop (${viewport.width}x${viewport.height}) total sticky header <= 108px, got ${metrics.headerHeight}px`
          )
          assert.ok(
            metrics.navCenterDelta <= 4,
            `Expected desktop (${viewport.width}x${viewport.height}) <nav> center within 4px of viewport center, got ${metrics.navCenterDelta.toFixed(2)}px`
          )
          assert.ok(
            metrics.listCenterDelta <= 4,
            `Expected desktop (${viewport.width}x${viewport.height}) nav <ul> center within 4px of viewport center, got ${metrics.listCenterDelta.toFixed(2)}px`
          )
          assert.ok(
            metrics.tocGap >= 18,
            `Expected /shipping-policy ON THIS PAGE sidebar >= 18px below sticky header at ${viewport.width}x${viewport.height}, got ${metrics.tocGap.toFixed(1)}px`
          )
          assert.ok(
            metrics.tocHeadingGap >= 18,
            `Expected /shipping-policy ON THIS PAGE heading >= 18px below sticky header at ${viewport.width}x${viewport.height}, got ${metrics.tocHeadingGap.toFixed(1)}px`
          )
          assert.equal(metrics.headerBackdrop, 'none')
          assert.equal(metrics.mainNavBackdrop, 'none')
          assert.ok(
            metrics.overflow <= 0,
            `Expected 0 horizontal overflow at ${viewport.width}x${viewport.height}, got ${metrics.overflow}`
          )
          assert.deepEqual(errors, [])
        } finally {
          await page.close()
        }
      }

      // Mobile 390x844
      {
        const { page, errors } = await openPage(origin, { width: 390, height: 844 })
        try {
          await page.goto('/shipping-policy', { waitUntil: 'networkidle' })
          await page.getByTestId('header-main-nav').waitFor({ state: 'visible' })

          const mobileMetrics = await page.evaluate(() => {
            const header = document.querySelector('header')!
            const mainNav = document.querySelector('[data-testid="header-main-nav"]')!
            const bar = document.querySelector('[data-testid="top-announcement-bar"]')!
            const headerRect = header.getBoundingClientRect()
            const mainNavRect = mainNav.getBoundingClientRect()
            return {
              mainNavHeight: mainNavRect.height,
              headerHeight: headerRect.height,
              headerBackdrop: getComputedStyle(header).backdropFilter,
              mainNavBackdrop: getComputedStyle(mainNav).backdropFilter,
              barBackdrop: getComputedStyle(bar).backdropFilter,
              overflow: document.documentElement.scrollWidth - document.documentElement.clientWidth,
            }
          })

          assert.ok(
            Math.abs(mobileMetrics.mainNavHeight - 56) <= 1,
            `Expected mobile 390x844 white main nav height 56px (±1px), got ${mobileMetrics.mainNavHeight}px`
          )
          assert.ok(
            mobileMetrics.headerHeight <= 94,
            `Expected mobile 390x844 total sticky header <= 94px, got ${mobileMetrics.headerHeight}px`
          )
          assert.equal(mobileMetrics.headerBackdrop, 'none')
          assert.equal(mobileMetrics.mainNavBackdrop, 'none')
          assert.equal(mobileMetrics.barBackdrop, 'none')
          assert.ok(
            mobileMetrics.overflow <= 0,
            `Expected 0 horizontal overflow at mobile 390x844, got ${mobileMetrics.overflow}`
          )
          assert.deepEqual(errors, [])
        } finally {
          await page.close()
        }
      }
    })
  })
})
