import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { describe, it } from 'node:test'
import React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import ts from 'typescript'
import type { StoryItem } from '@d4u/contracts/stories'
import * as hotContent from '../src/content/pages/hot.ts'
import { HOT_STORY_VIDEOS, type HotStoryVideoItem } from '../src/content/pages/hot.ts'
import {
  resolveHomepageStories,
  type StoreStoriesFetchResult,
} from '../src/lib/stories-api.ts'
import { fetchHomepageData } from '../src/lib/storefront-api.ts'

const WEB_ROOT = path.resolve(import.meta.dirname, '..')
const SRC_ROOT = path.join(WEB_ROOT, 'src')

function readWebFile(relPath: string): string {
  return readFileSync(path.join(WEB_ROOT, relPath), 'utf8')
}

function loadTsxModule<T extends Record<string, unknown>>(
  relPath: string,
  mocks: Record<string, unknown>
): T {
  const source = readFileSync(path.join(SRC_ROOT, relPath), 'utf8')
  const { outputText } = ts.transpileModule(source, {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022,
      jsx: ts.JsxEmit.React,
      esModuleInterop: true,
    },
  })
  const mod = { exports: {} as T }
  new Function('require', 'module', 'exports', 'React', outputText)(
    (spec: string) => {
      if (spec in mocks) return mocks[spec]
      throw new Error(`Unexpected import ${spec} in ${relPath}`)
    },
    mod,
    mod.exports,
    React
  )
  return mod.exports
}

function makeStory(id: string, shortTitle: string): StoryItem {
  return {
    id,
    name: `Custom Piece ${id}`,
    shortTitle,
    category: 'Nameplates',
    categoryUrl: '/product-category/high-custom/pendant',
    tones: ['Gold'],
    primaryTone: 'Gold',
    videoUrl: `https://img.3654u.top/c365/medusa/stories/${id}.mp4`,
    posterUrl: `https://img.3654u.top/c365/medusa/stories/${id}.webp`,
    width: 720,
    height: 1280,
    ratio: 0.563,
    durationSec: 12,
    durationText: '0:12',
  }
}

describe('Item 1026: Homepage Fresh Drops replaced with /custom Hot Stories', () => {
  it('replaces JUST LANDED / Fresh Drops slot on / with HomepageStoriesSection and eliminates unused feed=fresh fetch', async () => {
    const homeSrc = readWebFile('src/app/page.tsx').replace(
      /\/\*[\s\S]*?\*\/|\/\/.*$/gm,
      ''
    )
    assert.equal(homeSrc.includes('JUST LANDED'), false)
    assert.equal(homeSrc.includes('Fresh Drops'), false)
    assert.equal(homeSrc.includes('sectionKey="fresh-drops"'), false)
    assert.equal(homeSrc.includes('data.freshDrops'), false)

    // HomepageStoriesSection is placed directly between LiveSaleSection and WhatsHotShowcase
    const liveIdx = homeSrc.indexOf('<LiveSaleSection')
    const storiesIdx = homeSrc.indexOf('<HomepageStoriesSection')
    const whatsHotIdx = homeSrc.indexOf('<WhatsHotShowcase')
    assert.ok(liveIdx >= 0 && storiesIdx > liveIdx && whatsHotIdx > storiesIdx)

    // fetchHomepageData no longer requests /store/catalog/products?feed=fresh
    const fetchedUrls: string[] = []
    await fetchHomepageData({
      env: {
        MEDUSA_BACKEND_URL: 'http://127.0.0.1:9000',
        MEDUSA_PUBLISHABLE_KEY: 'pk_test_1026',
      },
      fetchImpl: async (input) => {
        const url = String(input)
        fetchedUrls.push(url)
        if (url.includes('action=homepage_settings')) {
          return Response.json({
            hot_tags: [{ slug: 'new-arrival-2026', name: 'New Arrival 2026' }],
            collections: [{ slug: 'cursive', name: 'Cursive' }],
          })
        }
        return Response.json({ products: [], count: 0 })
      },
    })
    assert.equal(
      fetchedUrls.some((u) => u.includes('feed=fresh')),
      false,
      'Homepage SSR must not fetch unused feed=fresh'
    )
    assert.ok(fetchedUrls.some((u) => u.includes('feed=live')))
  })

  it('resolves homepage stories from published homepage -> published high-custom -> 53 static HOT_STORY_VIDEOS baseline', () => {
    const homePublished: StoreStoriesFetchResult = {
      status: 'published',
      fallback: false,
      placement: 'homepage',
      version: 2,
      updated_at: '2026-12-29T00:00:00.000Z',
      items: [makeStory('home-only-1', 'Home Only')],
    }
    const homePublishedEmpty: StoreStoriesFetchResult = {
      status: 'published',
      fallback: false,
      placement: 'homepage',
      version: 3,
      updated_at: '2026-12-29T00:00:00.000Z',
      items: [],
    }
    const homeUninit: StoreStoriesFetchResult = {
      status: 'uninitialized',
      fallback: true,
      reason: 'uninitialized',
      placement: 'homepage',
      version: null,
      updated_at: null,
      items: [],
    }
    const hcPublished: StoreStoriesFetchResult = {
      status: 'published',
      fallback: false,
      placement: 'high-custom',
      version: 4,
      updated_at: '2026-12-29T00:00:00.000Z',
      items: [makeStory('hc-live-1', 'HC Live 1'), makeStory('hc-live-2', 'HC Live 2')],
    }
    const hcUninit: StoreStoriesFetchResult = {
      status: 'uninitialized',
      fallback: true,
      reason: 'uninitialized',
      placement: 'high-custom',
      version: null,
      updated_at: null,
      items: [],
    }

    // 1. Explicit published homepage wins over high-custom
    assert.deepEqual(
      resolveHomepageStories(homePublished, hcPublished).map((s) => s.id),
      ['home-only-1']
    )

    // 2. Explicit published empty homepage hides the slot
    assert.deepEqual(resolveHomepageStories(homePublishedEmpty, hcPublished), [])

    // 3. Uninitialized homepage inherits live published high-custom stories
    assert.deepEqual(
      resolveHomepageStories(homeUninit, hcPublished).map((s) => s.id),
      ['hc-live-1', 'hc-live-2']
    )

    // 4. Both uninitialized -> falls back to the 53 curated HOT_STORY_VIDEOS baseline
    const baseline = resolveHomepageStories(homeUninit, hcUninit)
    assert.equal(baseline.length, HOT_STORY_VIDEOS.length)
    assert.equal(baseline[0]?.id, HOT_STORY_VIDEOS[0]?.id)
  })

  it('renders HomepageStoriesSection with editorial header, View All -> /product-category/high-custom, zero backdrop-blur, and preserves /custom rail intact', () => {
    const { HighCustomHotStoriesRail } = loadTsxModule<{
      HighCustomHotStoriesRail: React.ComponentType<Record<string, unknown>>
    }>('components/hot/HighCustomHotStoriesRail.tsx', {
      react: React,
      '@/content/pages/hot': hotContent,
      './HotIcons': {
        HotChevronLeftIcon: () => React.createElement('svg', { 'data-icon': 'left' }),
        HotChevronRightIcon: () => React.createElement('svg', { 'data-icon': 'right' }),
        HotPlayIcon: () => React.createElement('svg', { 'data-icon': 'play' }),
      },
      './HotStoryPlayer': {
        HotStoryPlayer: () => null,
      },
      './hot-stories.css': {},
    })

    const { HomepageStoriesSection } = loadTsxModule<{
      HomepageStoriesSection: React.ComponentType<{ videos: readonly HotStoryVideoItem[] }>
    }>('components/storefront/HomepageStoriesSection.tsx', {
      react: React,
      'next/link': {
        __esModule: true,
        default: ({ href, children, ...rest }: Record<string, unknown>) =>
          React.createElement('a', { href: String(href), ...rest }, children as React.ReactNode),
      },
      '@/components/hot/HighCustomHotStoriesRail': { HighCustomHotStoriesRail },
    })

    const sample = [makeStory('hot-40', 'Custom Chain'), makeStory('hot-41', 'Diamond Pendant')]

    // Homepage editorial rendering
    const homeHtml = renderToStaticMarkup(
      React.createElement(HomepageStoriesSection, { videos: sample })
    )
    assert.ok(homeHtml.includes('data-home-stories-section="true"'))
    assert.ok(homeHtml.includes('overflow-x-clip'))
    assert.ok(homeHtml.includes('bg-white'))
    assert.ok(homeHtml.includes('max-w-[1200px] mx-auto'))
    assert.ok(homeHtml.includes('CUSTOM STORIES'))
    assert.ok(homeHtml.includes('Trending Now'))
    assert.equal(homeHtml.includes('Hot Stories'), false)
    assert.ok(homeHtml.includes('aria-label="Trending custom jewelry stories"'))
    assert.ok(homeHtml.includes('href="/product-category/high-custom"'))
    assert.ok(homeHtml.includes('data-testid="hot-story-card"'))
    assert.equal(homeHtml.includes('border-b border-[#ECE9E2]'), false)

    // /custom default rendering stays 100% intact (h1 "Trending Now", no eyebrow, no View All link)
    const customHtml = renderToStaticMarkup(
      React.createElement(HighCustomHotStoriesRail, { videos: sample })
    )
    assert.ok(customHtml.includes('<h1 id="hc-hot-title" class="hc-heading">Trending Now</h1>'))
    assert.ok(customHtml.includes('aria-label="Trending custom jewelry videos"'))
    assert.equal(customHtml.includes('hc-eyebrow'), false)
    assert.equal(customHtml.includes('View All'), false)

    // Zero backdrop-blur & HotStoryPlayer preserves Message Us copy
    for (const rel of [
      'src/components/storefront/HomepageStoriesSection.tsx',
      'src/components/hot/HighCustomHotStoriesRail.tsx',
      'src/components/hot/HotStoryPlayer.tsx',
      'src/components/hot/hot-stories.css',
      'src/app/page.tsx',
    ]) {
      assert.equal(
        /backdrop-blur|backdrop-filter/i.test(readWebFile(rel)),
        false,
        `${rel} must contain zero backdrop-blur`
      )
    }
    assert.ok(readWebFile('src/components/hot/HotStoryPlayer.tsx').includes('<span>Message Us</span>'))
  })
})
