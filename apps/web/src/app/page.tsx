import { Suspense } from 'react'
import type { Metadata } from 'next'
import { BrandScrollMarquee } from '@/components/storefront/BrandScrollMarquee'
import { CategoryShowcase } from '@/components/storefront/CategoryShowcase'
import { HeroBanner } from '@/components/storefront/HeroBanner'
import { LiveSaleSection } from '@/components/storefront/LiveSaleSection'
import { OurServiceSection } from '@/components/storefront/OurServiceSection'
import {
  ProductShelfCarousel,
  type ShelfTabItem,
} from '@/components/storefront/ProductShelfCarousel'
import { VerifiedReviewsIsland } from '@/components/storefront/VerifiedReviewsIsland'
import { VideoShowcaseSection } from '@/components/storefront/VideoShowcaseSection'
import { WhatsHotShowcase } from '@/components/storefront/WhatsHotShowcase'
import { fetchHomepageData } from '@/lib/storefront-api'

export const dynamic = 'force-dynamic'

export const metadata: Metadata = {
  title: '365D4U | Custom Fine Jewelry & Iced Out Chains',
  description:
    'Shop custom fine jewelry, VVS moissanite & 14K/18K gold chains, custom pendants, signature designs, and ready-to-ship drops with 1.5 years free warranty.',
  openGraph: {
    title: '365D4U | Custom Fine Jewelry & Iced Out Chains',
    description:
      'Bespoke fine jewelry crafted to order — chains, custom pendants, signature designs, and verified client reviews.',
    type: 'website',
  },
}

function ReviewsSkeleton() {
  return (
    <section
      aria-hidden="true"
      className="w-full py-[40px] md:py-[60px] bg-[#f8f9fa]"
    >
      <div className="max-w-[1200px] mx-auto px-[20px]">
        <div className="h-9 w-52 rounded bg-[#e5e7eb] mb-[30px]" />
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-[20px]">
          {Array.from({ length: 4 }).map((_, idx) => (
            <div
              key={idx}
              className="rounded-[12px] bg-white p-[25px] shadow-[0_4px_20px_rgba(0,0,0,0.08)]"
            >
              <div className="aspect-square rounded-[8px] bg-[#f3f4f6] mb-[15px]" />
              <div className="h-3.5 w-3/4 rounded bg-[#f3f4f6] mb-2" />
              <div className="h-3 w-full rounded bg-[#f3f4f6] mb-1.5" />
              <div className="h-3 w-2/3 rounded bg-[#f3f4f6]" />
            </div>
          ))}
        </div>
      </div>
    </section>
  )
}

export default async function StorefrontHomePage() {
  const data = await fetchHomepageData()
  const hasLiveSaleProducts = data.liveSaleProducts.length > 0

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
      {/* 1. Full-Width Hero Carousel (hidden when live sale products take over, matching original home.js) */}
      {!hasLiveSaleProducts ? <HeroBanner slides={data.slides} /> : null}

      {/* 2. Scrolling Craftsmanship / Setting Styles Marquee */}
      {!hasLiveSaleProducts ? <BrandScrollMarquee /> : null}

      {/* 3. Live Ad & Live Sale Picks (conditional when active) */}
      <LiveSaleSection
        liveAd={data.liveAd}
        products={data.liveSaleProducts}
      />

      {/* 4. Fresh Drops */}
      <ProductShelfCarousel
        title="Fresh Drops"
        defaultMoreHref="/shop"
        initialProducts={data.freshDrops}
        priorityImages
      />

      {/* 5. What's Hot (Proposal B: Warm-Stone Flagship Showcase Band) */}
      {hotTagTabs.length > 0 ? (
        <WhatsHotShowcase
          tabs={hotTagTabs}
          initialProducts={data.initialHotTagProducts}
          defaultMoreHref={hotTagTabs[0]?.moreHref || '/shop'}
        />
      ) : null}

      {/* 6. Collections (Interactive Collection Tabs) */}
      {collectionTabs.length > 0 ? (
        <ProductShelfCarousel
          title="Collections"
          defaultMoreHref={collectionTabs[0]?.moreHref || '/shop'}
          initialProducts={data.initialCollectionProducts}
          tabs={collectionTabs}
          shelfKind="collection"
        />
      ) : null}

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
