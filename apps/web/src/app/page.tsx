import { Suspense } from 'react'
import type { Metadata } from 'next'
import { WaterfallVideoProvider } from '@/components/catalog/WaterfallVideoContext'
import { BrandScrollMarquee } from '@/components/storefront/BrandScrollMarquee'
import { CategoryShowcase } from '@/components/storefront/CategoryShowcase'
import { HeroBanner } from '@/components/storefront/HeroBanner'
import { HomepageStoriesSection } from '@/components/storefront/HomepageStoriesSection'
import { LiveSaleSection } from '@/components/storefront/LiveSaleSection'
import { OurServiceSection } from '@/components/storefront/OurServiceSection'
import {
  ProductShelfCarousel,
  type ShelfTabItem,
} from '@/components/storefront/ProductShelfCarousel'
import { VerifiedReviewsIsland } from '@/components/storefront/VerifiedReviewsIsland'
import { VideoShowcaseSection } from '@/components/storefront/VideoShowcaseSection'
import { WhatsHotShowcase } from '@/components/storefront/WhatsHotShowcase'
import { composeHomepageHeroSlides } from '@/lib/hero-slides'
import { buildStorefrontPageMetadata } from '@/lib/seo-metadata'
import { fetchStoreStories, resolveHomepageStories } from '@/lib/stories-api'
import { fetchHomepageData } from '@/lib/storefront-api'

export const dynamic = 'force-dynamic'

export const metadata: Metadata = buildStorefrontPageMetadata({
  title: {
    absolute: '365D4U | Custom Fine Jewelry & Iced Out Chains',
  },
  ogTitle: '365D4U | Custom Fine Jewelry & Iced Out Chains',
  description:
    'Shop custom fine jewelry, VVS moissanite & 14K/18K gold chains, custom pendants, signature designs, and ready-to-ship drops with 1.5 years free warranty.',
  ogDescription:
    'Bespoke fine jewelry crafted to order — chains, custom pendants, signature designs, and verified client reviews.',
  canonicalPath: '/',
})

function ReviewsSkeleton() {
  return (
    <section
      aria-hidden="true"
      className="w-full bg-white border-t border-[#ECE9E2] py-10 sm:py-14"
    >
      <div className="max-w-[1200px] mx-auto px-4 sm:px-5">
        <div className="mb-7 sm:mb-8">
          <div className="h-3 w-28 rounded bg-[#ECE9E2] mb-2" />
          <div className="h-8 w-52 rounded bg-[#ECE9E2]" />
        </div>
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-5">
          {Array.from({ length: 4 }).map((_, idx) => (
            <div
              key={idx}
              className="rounded-[14px] bg-white border border-[#ECE9E2] p-4 flex flex-col justify-between"
            >
              <div>
                <div className="aspect-square w-full rounded-[10px] bg-[#F7F6F3] mb-3.5" />
                <div className="h-3 w-28 rounded bg-[#ECE9E2] mb-3" />
                <div className="h-3.5 w-full rounded bg-[#ECE9E2] mb-2" />
                <div className="h-3.5 w-5/6 rounded bg-[#ECE9E2] mb-2" />
                <div className="h-3.5 w-2/3 rounded bg-[#ECE9E2]" />
              </div>
              <div className="pt-3.5 mt-4 border-t border-[#ECE9E2] flex items-center justify-between">
                <div className="h-3.5 w-24 rounded bg-[#ECE9E2]" />
                <div className="h-3 w-16 rounded bg-[#ECE9E2]" />
              </div>
            </div>
          ))}
        </div>
      </div>
    </section>
  )
}

export default async function StorefrontHomePage() {
  const [data, homepageStoriesResult, highCustomStoriesResult] =
    await Promise.all([
      fetchHomepageData(),
      fetchStoreStories('homepage'),
      fetchStoreStories('high-custom'),
    ])
  const homepageStories = resolveHomepageStories(
    homepageStoriesResult,
    highCustomStoriesResult
  )
  const hasLiveSaleProducts = data.liveSaleProducts.length > 0
  const heroSlides = composeHomepageHeroSlides(data.slides, {
    hasLiveSaleProducts: data.bannerIsLiveSale ?? hasLiveSaleProducts,
  })

  const hotTagTabs: ShelfTabItem[] = data.hotTags.map((tag) => ({
    id: tag.id,
    key: tag.slug,
    label: tag.name,
    moreHref: tag.href,
  }))

  const collectionTabs: ShelfTabItem[] = data.collections.map((col) => ({
    id: col.id,
    key: col.slug,
    label: col.name,
    moreHref: col.href,
  }))

  return (
    <main id="main-content" className="w-full bg-white text-[#111111]">
      <HeroBanner
        slides={heroSlides}
        initialServerNow={data.bannerServerNow ?? null}
        initialNextChangeAt={data.bannerNextChangeAt ?? null}
      />

      {/* 2. Scrolling Craftsmanship / Setting Styles Marquee */}
      {!hasLiveSaleProducts ? <BrandScrollMarquee /> : null}

      <WaterfallVideoProvider>
        {/* 3. Live Ad & Live Sale Picks (conditional when active) */}
        <LiveSaleSection
          liveAd={data.liveAd}
          products={data.liveSaleProducts}
        />

        {/* 4. Hot Stories (Reused from /product-category/high-custom, replacing Fresh Drops) */}
        {homepageStories.length > 0 ? (
          <HomepageStoriesSection videos={homepageStories} />
        ) : null}

        {/* 5. What's Hot (Unified Pure-White Editorial Showcase) */}
        {hotTagTabs.length > 0 ? (
          <WhatsHotShowcase
            tabs={hotTagTabs}
            initialProducts={data.initialHotTagProducts}
            initialItems={data.initialHotTagItems}
            defaultMoreHref={hotTagTabs[0]?.moreHref || '/shop'}
          />
        ) : null}

        {/* 6. Collections (Unified Pure-White Editorial Showcase with Single-Row Pill Rail) */}
        {collectionTabs.length > 0 ? (
          <ProductShelfCarousel
            sectionKey="collections"
            eyebrow="SIGNATURE STYLES"
            title="Collections"
            defaultMoreHref={collectionTabs[0]?.moreHref || '/shop'}
            initialProducts={data.initialCollectionProducts}
            tabs={collectionTabs}
            shelfKind="collection"
            showTopDivider
          />
        ) : null}
      </WaterfallVideoProvider>

      {/* 7. Category (Stacked Full-Width Cinematic Banners) */}
      <CategoryShowcase banners={data.categoryBanners} />

      {/* 8. Our Service (3-Column Light Gray Trust Band) */}
      <OurServiceSection />

      {/* 9. Video Showcase (3-Column Square Grid on Desktop / Snap Carousel on Mobile) */}
      <VideoShowcaseSection videos={data.videos} />

      {/* 10. Customer Says (Dynamic no-store Reviews Slider + Lightbox Modal) */}
      <Suspense fallback={<ReviewsSkeleton />}>
        <VerifiedReviewsIsland />
      </Suspense>
    </main>
  )
}
