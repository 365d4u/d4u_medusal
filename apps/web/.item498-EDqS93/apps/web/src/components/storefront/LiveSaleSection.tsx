'use client'

import { useEffect, useRef, useState } from 'react'
import Link from 'next/link'
import { toSafeCoverVideoUrl } from '@/lib/media-url'
import type { CatalogProductCard, HomepageLiveAd } from '@/lib/storefront-api'
import { SITE_UI_ASSETS } from '@/lib/site-assets'
import { LIVE_SIZES } from '@/lib/responsive-images'
import { CardCoverVideo } from './CardCoverVideo'
import { CardNavigationFeedback } from './CardNavigationFeedback'
import {
  LazyAmbientVideo,
  useViewportMediaPreferences,
} from './LazyAmbientVideo'
import { SafeMediaImage } from './SafeMediaImage'

export interface LiveSaleSectionProps {
  liveAd: HomepageLiveAd | null
  products: CatalogProductCard[]
}

function formatCountdownParts(endTs: number, nowSec: number) {
  const remain = endTs - nowSec
  if (remain <= 0) return null
  return {
    d: String(Math.floor(remain / 86400)).padStart(2, '0'),
    h: String(Math.floor((remain % 86400) / 3600)).padStart(2, '0'),
    m: String(Math.floor((remain % 3600) / 60)).padStart(2, '0'),
  }
}

/**
 * 1:1 replica of `.live-ad` and `.live-sale-entry` sections from `home.html` & `home.js`.
 * Hidden cleanly when neither a live ad nor active live-sale products exist.
 */
export function LiveSaleSection({ liveAd, products }: LiveSaleSectionProps) {
  const scrollRef = useRef<HTMLDivElement | null>(null)
  const [nowSec, setNowSec] = useState<number>(() => Math.floor(Date.now() / 1000))
  const [canLeft, setCanLeft] = useState(false)
  const [canRight, setCanRight] = useState(true)
  const [hoveredProductId, setHoveredProductId] = useState<string | null>(null)
  const mediaPrefs = useViewportMediaPreferences()

  const hasCountdowns = products.some((p) => p.flashEndTs && p.flashEndTs > 0)

  useEffect(() => {
    if (!hasCountdowns) return
    const timer = setInterval(() => {
      setNowSec(Math.floor(Date.now() / 1000))
    }, 1000)
    return () => clearInterval(timer)
  }, [hasCountdowns])

  const updateArrows = () => {
    const el = scrollRef.current
    if (!el) return
    const maxScroll = el.scrollWidth - el.clientWidth
    setCanLeft(el.scrollLeft > 1)
    setCanRight(el.scrollLeft < maxScroll - 1)
  }

  useEffect(() => {
    updateArrows()
    window.addEventListener('resize', updateArrows)
    return () => window.removeEventListener('resize', updateArrows)
  }, [products.length])

  const scrollByCards = (dir: -1 | 1) => {
    const el = scrollRef.current
    if (!el) return
    const card = el.querySelector<HTMLElement>('a')
    const distance = card ? (card.offsetWidth + 16) * 4 : el.clientWidth
    el.scrollBy({ left: dir * distance, behavior: 'smooth' })
  }

  return (
    <>
      {liveAd && (liveAd.imageUrl || liveAd.videoUrl) ? (
        <div className="w-full md:w-[calc(100%-40px)] max-w-[1200px] mx-auto my-[20px]">
          <div className="relative">
            <SafeMediaImage
              src={SITE_UI_ASSETS.live.iconWhite}
              sizes="(min-width: 768px) 64px, 48px"
              thumbnail="icon"
              alt="LIVE"
              width={1024}
              height={1024}
              loading="lazy"
              className="pointer-events-none absolute top-[8px] left-[15px] md:left-[24px] z-[3] w-[48px] md:w-[64px] h-auto object-contain"
            />
            {liveAd.href ? (
              <Link
                href={liveAd.href}
                prefetch={false}
                className="relative block overflow-hidden md:rounded-[16px]"
              >
                <CardNavigationFeedback />
                {liveAd.videoUrl ? (
                  <div className="relative w-full overflow-hidden md:rounded-[16px] bg-black">
                    {liveAd.imageUrl ? (
                      <SafeMediaImage
                        src={liveAd.imageUrl}
                        alt="Live Ad"
                        data-lazy-video-poster="true"
                        className="relative z-0 w-full h-auto block md:rounded-[16px] opacity-100"
                      />
                    ) : null}
                    <LazyAmbientVideo
                      src={liveAd.videoUrl}
                      poster={liveAd.imageUrl || undefined}
                      preferences={mediaPrefs}
                      className={
                        liveAd.imageUrl
                          ? 'absolute inset-0 w-full h-full object-cover object-center block md:rounded-[16px]'
                          : 'w-full h-auto block md:rounded-[16px] bg-black'
                      }
                    />
                  </div>
                ) : (
                  <SafeMediaImage
                    src={liveAd.imageUrl}
                    alt="Live Ad"
                    className="w-full h-auto block md:rounded-[16px] bg-black"
                  />
                )}
              </Link>
            ) : liveAd.videoUrl ? (
              <div className="relative w-full overflow-hidden md:rounded-[16px] bg-black">
                {liveAd.imageUrl ? (
                  <SafeMediaImage
                    src={liveAd.imageUrl}
                    alt="Live Ad"
                    data-lazy-video-poster="true"
                    className="relative z-0 w-full h-auto block md:rounded-[16px] opacity-100"
                  />
                ) : null}
                <LazyAmbientVideo
                  src={liveAd.videoUrl}
                  poster={liveAd.imageUrl || undefined}
                  preferences={mediaPrefs}
                  className={
                    liveAd.imageUrl
                      ? 'absolute inset-0 w-full h-full object-cover object-center block md:rounded-[16px]'
                      : 'w-full h-auto block md:rounded-[16px] bg-black'
                  }
                />
              </div>
            ) : (
              <SafeMediaImage
                src={liveAd.imageUrl}
                alt="Live Ad"
                className="w-full h-auto block md:rounded-[16px] bg-black"
              />
            )}
          </div>
        </div>
      ) : null}

      {products.length > 0 ? (
        <section
          aria-label="Live Sale Picks"
          className="max-w-[1200px] mx-auto my-[24px] md:mt-[34px] md:mb-[28px] px-[16px] md:px-[20px]"
        >
          <div className="rounded-[12px] md:rounded-[16px] bg-[#f1f1f1] text-[#111] p-[16px] md:px-[26px] md:py-[42px]">
            <Link
              href="/shop?sale=live"
              prefetch={false}
              aria-label="Shop Live Sale products"
              className="relative block overflow-hidden rounded-[8px] md:rounded-[12px] no-underline"
            >
              <CardNavigationFeedback />
              <picture className="block w-full">
                <source media="(max-width: 767px)" srcSet={SITE_UI_ASSETS.live.posterMobile} width={1536} height={1024} />
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img
                  src={SITE_UI_ASSETS.live.posterDesktop}
                  alt="Live Sale"
                  width={2048}
                  height={768}
                  loading="lazy"
                  decoding="async"
                  className="w-full h-auto block rounded-[8px] md:rounded-[12px]"
                />
              </picture>
            </Link>

            <div className="mt-[24px] relative">
              <div className="flex md:grid md:grid-cols-[1fr_auto] items-center justify-between gap-[16px] mb-[12px] md:mb-[18px]">
                <h2 className="text-[18px] md:text-[20px] font-bold leading-[1.2] text-[#111] m-0">
                  Live Sale Picks
                </h2>

                <div className="flex items-center gap-[10px]">
                  <Link
                    href="/shop?sale=live"
                    prefetch={false}
                    className="relative overflow-hidden inline-flex items-center gap-[8px] rounded-[25px] border-2 border-[#333] bg-white px-[22px] py-[10px] text-[14px] font-medium text-[#333] no-underline hover:bg-[#333] hover:text-white transition-all whitespace-nowrap"
                  >
                    <CardNavigationFeedback />
                    View More →
                  </Link>
                  <div className="hidden md:flex gap-[10px]">
                    <button
                      type="button"
                      disabled={!canLeft}
                      onClick={() => scrollByCards(-1)}
                      aria-label="Previous live sale products"
                      className="w-[40px] h-[40px] rounded-full border border-[#e0e0e0] bg-white text-[#333] flex items-center justify-center hover:border-[#111] disabled:opacity-30 cursor-pointer"
                    >
                      <svg fill="none" height="22" viewBox="0 0 24 24" width="22">
                        <path
                          d="M15 18L9 12L15 6"
                          stroke="currentColor"
                          strokeLinecap="round"
                          strokeLinejoin="round"
                          strokeWidth="2"
                        />
                      </svg>
                    </button>
                    <button
                      type="button"
                      disabled={!canRight}
                      onClick={() => scrollByCards(1)}
                      aria-label="Next live sale products"
                      className="w-[40px] h-[40px] rounded-full border border-[#e0e0e0] bg-white text-[#333] flex items-center justify-center hover:border-[#111] disabled:opacity-30 cursor-pointer"
                    >
                      <svg fill="none" height="22" viewBox="0 0 24 24" width="22">
                        <path
                          d="M9 18L15 12L9 6"
                          stroke="currentColor"
                          strokeLinecap="round"
                          strokeLinejoin="round"
                          strokeWidth="2"
                        />
                      </svg>
                    </button>
                  </div>
                </div>
              </div>

              <div
                ref={scrollRef}
                onScroll={updateArrows}
                className="overflow-x-auto overflow-y-hidden scroll-smooth no-scrollbar snap-x snap-mandatory md:snap-none"
              >
                <div className="flex gap-[15px] md:gap-[16px]">
                  {products.map((item, idx) => {
                    const sold = item.flashSold ?? 0
                    const total = item.flashRemaining ?? 0
                    const pct = total + sold > 0 ? (total / (total + sold)) * 100 : 0
                    const parts = item.flashEndTs
                      ? formatCountdownParts(item.flashEndTs, nowSec)
                      : null
                    const coverVideoUrl = toSafeCoverVideoUrl(item.cover_video_url)

                    return (
                      <Link
                        key={item.id}
                        href={item.href}
                        prefetch={false}
                        data-live-sale-card={item.id}
                        data-has-cover-video={coverVideoUrl ? 'true' : undefined}
                        onMouseEnter={() => setHoveredProductId(item.id)}
                        onMouseLeave={() =>
                          setHoveredProductId((prev) => (prev === item.id ? null : prev))
                        }
                        className="relative block rounded-[12px] border border-[#eee] bg-[#f2f2f2] p-[10px] md:p-[12px] shrink-0 w-[58vw] min-w-[190px] max-w-[230px] md:w-[calc(25%-12px)] md:min-w-[260px] md:max-w-none snap-start no-underline text-inherit"
                      >
                        <CardNavigationFeedback />
                        <div className="relative w-full aspect-square rounded-[8px] bg-[#f7f7f7] overflow-hidden mb-[8px] md:mb-[10px]">
                          {coverVideoUrl ? (
                            <CardCoverVideo
                              productId={item.id}
                              coverVideoUrl={coverVideoUrl}
                              posterUrl={item.image}
                              alt={item.title}
                              order={idx}
                              hovered={hoveredProductId === item.id}
                              className="w-full h-full object-cover object-center block"
                            />
                          ) : item.video ? (
                            <div className="relative w-full h-full">
                              {item.image ? (
                                <SafeMediaImage
                                  src={item.image}
                                  alt={item.title}
                                  data-lazy-video-poster="true"
                                  className="relative z-0 w-full h-full object-cover object-center block opacity-100"
                                />
                              ) : null}
                              <LazyAmbientVideo
                                src={item.video}
                                poster={item.image || undefined}
                                preferences={mediaPrefs}
                                className={
                                  item.image
                                    ? 'absolute inset-0 w-full h-full object-cover object-center block'
                                    : 'w-full h-full object-cover object-center block'
                                }
                              />
                            </div>
                          ) : (
                            <SafeMediaImage
                              src={item.image}
                              sizes={LIVE_SIZES}
                              alt={item.title}
                              className="w-full h-full object-cover object-center block"
                            />
                          )}
                        </div>

                        <div className="flex flex-col gap-[5px] md:gap-[6px]">
                          <div className="text-[13px] md:text-[14px] font-semibold text-[#111] line-clamp-2 min-h-[36px] md:min-h-[39px]">
                            {item.title}
                          </div>

                          <div className="flex items-center justify-between gap-[8px]">
                            <div className="flex items-baseline gap-[8px]">
                              {item.price ? (
                                <span className="text-[14px] md:text-[16px] font-bold text-[#e60012] whitespace-nowrap tabular-nums">
                                  {item.hasFromPrefix ? `From $${item.price}` : `$${item.price}`}
                                </span>
                              ) : null}
                              {item.compareAtPrice ? (
                                <span className="text-[11px] md:text-[12px] text-[#999] line-through whitespace-nowrap tabular-nums">
                                  ${item.compareAtPrice}
                                </span>
                              ) : null}
                            </div>
                            {sold > 0 ? (
                              <span className="text-[11px] md:text-[12px] text-[#999] whitespace-nowrap">
                                {sold} sold
                              </span>
                            ) : null}
                          </div>

                          {total > 0 ? (
                            <div className="flex flex-col gap-[4px]">
                              <div className="w-full h-[6px] rounded-full bg-[#efefef] overflow-hidden">
                                <div
                                  className="h-full bg-[#ff3366]"
                                  style={{ width: `${pct}%` }}
                                />
                              </div>
                              <span className="text-[11px] md:text-[12px] text-[#ff3366]">
                                Only {total} left
                              </span>
                            </div>
                          ) : null}

                          <div className="flex items-center justify-between gap-[8px] mt-[2px]">
                            <div className="inline-flex items-center gap-[4px] text-[11px] md:text-[12px] text-[#666] flex-wrap">
                              {parts ? (
                                <>
                                  <span>Ends in</span>
                                  <span className="w-[22px] h-[22px] md:w-[26px] md:h-[26px] rounded-[6px] bg-[#ff3366] text-white inline-flex items-center justify-center font-semibold">
                                    {parts.d}
                                  </span>
                                  <span className="text-[#ff3366]">d:</span>
                                  <span className="w-[22px] h-[22px] md:w-[26px] md:h-[26px] rounded-[6px] bg-[#ff3366] text-white inline-flex items-center justify-center font-semibold">
                                    {parts.h}
                                  </span>
                                  <span className="text-[#ff3366]">h:</span>
                                  <span className="w-[22px] h-[22px] md:w-[26px] md:h-[26px] rounded-[6px] bg-[#ff3366] text-white inline-flex items-center justify-center font-semibold">
                                    {parts.m}
                                  </span>
                                  <span className="text-[#ff3366]">m</span>
                                </>
                              ) : (
                                <span>Hot deal</span>
                              )}
                            </div>
                            <span className="px-[10px] md:px-[12px] py-[4px] rounded-full bg-[#ff3366] text-white text-[12px] md:text-[13px] font-semibold whitespace-nowrap">
                              Buy now
                            </span>
                          </div>
                        </div>
                      </Link>
                    )
                  })}
                </div>
              </div>
            </div>
          </div>
        </section>
      ) : null}
    </>
  )
}
