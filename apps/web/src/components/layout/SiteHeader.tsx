'use client'

import { useEffect, useState, type FormEvent } from 'react'
import Link from 'next/link'
import { useRouter } from 'next/navigation'
import { Search, ShoppingBag, X } from 'lucide-react'
import { Drawer } from '@/components/ui/Drawer'
import { ButtonLink } from '@/components/ui/Button'
import {
  DEFAULT_NAV_MENU,
  DEFAULT_TOP_ANNOUNCEMENT,
  type NavMenuItem,
  type TopAnnouncement,
} from '@/lib/storefront-api'

const BRAND_LOGO_URL =
  'https://img.3654u.top/c365/2025/09/20251118-135140-1.png'

const QUICK_SEARCH_TERMS = [
  'Cuban Chain',
  'Custom Pendant',
  'Tennis Chain',
  'Photo Pendant',
  'Clover Bracelet',
  'Moissanite Ring',
] as const

export interface SiteHeaderProps {
  announcement?: TopAnnouncement
  announcements?: TopAnnouncement[]
  navItems?: NavMenuItem[]
}

/**
 * 1:1 faithful replica of the original 365D4U storefront header (`header.html` +
 * `navigation.css` + `navigation.js`) built with Next.js 15 & Tailwind v4.
 * Strictly isolated from customer auth/session cookies on public and `/pay/*` routes.
 */
export function SiteHeader({
  announcement,
  announcements,
  navItems,
}: SiteHeaderProps) {
  const router = useRouter()

  const [mobileMenuOpen, setMobileMenuOpen] = useState(false)
  const [searchOpen, setSearchOpen] = useState(false)
  const [bagOpen, setBagOpen] = useState(false)
  const [contactOpen, setContactOpen] = useState(false)
  const [searchQuery, setSearchQuery] = useState('')
  const [adIndex, setAdIndex] = useState(0)

  const adsList: TopAnnouncement[] =
    announcements && announcements.length > 0
      ? announcements
      : [announcement ?? { text: DEFAULT_TOP_ANNOUNCEMENT, href: null }]

  const menuItems = navItems && navItems.length > 0 ? navItems : DEFAULT_NAV_MENU

  useEffect(() => {
    if (adsList.length <= 1) return
    const timer = setInterval(() => {
      setAdIndex((prev) => (prev + 1) % adsList.length)
    }, 5000)
    return () => clearInterval(timer)
  }, [adsList.length])

  const activeAd = adsList[adIndex % adsList.length] ?? adsList[0]

  const handleSearchSubmit = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault()
    const trimmed = searchQuery.trim()
    setSearchOpen(false)
    if (trimmed) {
      router.push(`/search?q=${encodeURIComponent(trimmed)}`)
    } else {
      router.push('/shop')
    }
  }

  return (
    <>
      <header className="sticky top-0 z-40 bg-white">
        {/* Top Announcement Bar (#header-ad) */}
        <div className="bg-[#111111] text-white text-center px-[10px] md:px-0">
          <div className="relative h-[50px] overflow-hidden flex items-center justify-center">
            {activeAd.href ? (
              <Link
                key={`${adIndex}-${activeAd.text}`}
                href={activeAd.href}
                prefetch={false}
                className="d4u-header-ad-enter block w-full truncate text-[14px] md:text-[16px] leading-[50px] font-light text-white no-underline hover:opacity-90 transition-opacity"
              >
                {activeAd.text}
              </Link>
            ) : (
              <span
                key={`${adIndex}-${activeAd.text}`}
                className="d4u-header-ad-enter block w-full truncate text-[14px] md:text-[16px] leading-[50px] font-light text-white"
              >
                {activeAd.text}
              </span>
            )}
          </div>
        </div>

        {/* Main Navigation Row (.header-inner > .navDiv) */}
        <div className="w-full bg-white">
          <div className="mx-auto max-w-[1340px] px-[20px] py-[10px] md:py-[20px] flex items-center justify-between flex-nowrap">
            {/* Mobile Left: Hamburger Menu Button (hidden on desktop) */}
            <div className="flex w-1/3 items-center justify-start md:hidden">
              <button
                type="button"
                onClick={() => setMobileMenuOpen(true)}
                aria-label="Menu"
                aria-expanded={mobileMenuOpen}
                className="inline-flex h-10 w-10 -ml-2 items-center justify-center text-[#111111] cursor-pointer"
              >
                <span className="relative block w-[16px] h-[12px]">
                  <span className="absolute left-0 right-0 top-0 h-[2px] bg-[#000]" />
                  <span className="absolute left-0 right-0 top-[5px] h-[2px] bg-[#000]" />
                  <span className="absolute left-0 right-0 bottom-0 h-[2px] bg-[#000]" />
                </span>
              </button>
            </div>

            {/* Logo (Centered on Mobile, Left 197px column on Desktop) */}
            <div className="flex w-1/3 md:w-[197px] shrink-0 items-center justify-center md:justify-start">
              <Link
                href="/"
                aria-label="365D4U Home"
                className="flex h-[50px] w-[50px] md:h-[80px] md:w-[80px] items-center justify-center md:justify-start"
              >
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img
                  src={BRAND_LOGO_URL}
                  alt="365D4U"
                  width={50}
                  height={50}
                  fetchPriority="high"
                  decoding="async"
                  className="h-[50px] w-[50px] object-cover block"
                />
              </Link>
            </div>

            {/* Desktop Center: Original 4-item Category Navigation with Multi-level Hover Dropdowns */}
            <nav aria-label="Primary" className="hidden md:flex flex-1 items-center justify-center">
              <ul className="flex flex-wrap items-center justify-center gap-[24px] py-[16px] m-0 list-none">
                {menuItems.map((item) => (
                  <li key={item.key} className="group/nav relative">
                    <Link
                      href={item.href}
                      prefetch={false}
                      className="inline-block rounded-full px-[14px] py-[8px] text-[18px] font-normal text-[#111111] no-underline whitespace-nowrap transition-colors duration-200 hover:bg-black/[0.06] group-hover/nav:bg-black/[0.06]"
                    >
                      {item.name}
                    </Link>

                    {item.children.length > 0 ? (
                      <div className="invisible opacity-0 translate-y-[6px] pointer-events-none group-hover/nav:visible group-hover/nav:opacity-100 group-hover/nav:translate-y-0 group-hover/nav:pointer-events-auto group-focus-within/nav:visible group-focus-within/nav:opacity-100 group-focus-within/nav:translate-y-0 group-focus-within/nav:pointer-events-auto absolute top-full left-1/2 -translate-x-1/2 pt-[8px] z-50 transition-all duration-200">
                        <div className="min-w-[220px] rounded-[22px] bg-white px-[16px] py-[12px] shadow-[0_8px_24px_rgba(0,0,0,0.12)]">
                          {item.children.map((ch) => (
                            <div key={ch.slug} className="group/sub relative">
                              <Link
                                href={ch.href}
                                prefetch={false}
                                className="block py-[8px] text-[18px] font-normal text-[#333333] hover:text-black no-underline whitespace-nowrap"
                              >
                                {ch.name}
                              </Link>

                              {ch.children.length > 0 ? (
                                <div className="invisible opacity-0 translate-x-[6px] pointer-events-none group-hover/sub:visible group-hover/sub:opacity-100 group-hover/sub:translate-x-0 group-hover/sub:pointer-events-auto absolute top-0 left-full pl-[14px] z-50 transition-all duration-200">
                                  <div className="min-w-[220px] rounded-[22px] bg-white px-[16px] py-[12px] shadow-[0_8px_24px_rgba(0,0,0,0.12)]">
                                    {ch.children.map((gc) => (
                                      <Link
                                        key={gc.slug}
                                        href={gc.href}
                                        prefetch={false}
                                        className="block py-[8px] text-[18px] font-normal text-[#333333] hover:text-black no-underline whitespace-nowrap"
                                      >
                                        {gc.name}
                                      </Link>
                                    ))}
                                  </div>
                                </div>
                              ) : null}
                            </div>
                          ))}
                        </div>
                      </div>
                    ) : null}
                  </li>
                ))}
              </ul>
            </nav>

            {/* Right: Original Utility Icon Group (Mail desktop-only, Search, Account, Cart) */}
            <div className="flex w-1/3 md:w-[197px] shrink-0 items-center justify-end gap-[8px] md:gap-[10px]">
              {/* Desktop Mail / Quick Contact Hover Popover */}
              <div
                className="relative hidden md:inline-flex items-center pr-[14px]"
                onMouseEnter={() => setContactOpen(true)}
                onMouseLeave={() => setContactOpen(false)}
              >
                <button
                  type="button"
                  onClick={() => setContactOpen((v) => !v)}
                  aria-label="Contact 365D4U"
                  aria-expanded={contactOpen}
                  className="inline-flex items-center justify-center w-[23px] h-[23px] text-[#111111] cursor-pointer"
                >
                  <svg
                    aria-hidden="true"
                    fill="none"
                    height="24"
                    viewBox="0 0 24 24"
                    width="24"
                    className="w-full h-auto block"
                  >
                    <path
                      d="M4 4H20C21.1 4 22 4.9 22 6V18C22 19.1 21.1 20 20 20H4C2.9 20 2 19.1 2 18V6C2 4.9 2.9 4 4 4Z"
                      stroke="currentColor"
                      strokeLinecap="round"
                      strokeLinejoin="round"
                      strokeWidth="2"
                    />
                    <polyline
                      points="22,6 12,13 2,6"
                      stroke="currentColor"
                      strokeLinecap="round"
                      strokeLinejoin="round"
                      strokeWidth="2"
                    />
                  </svg>
                </button>

                {contactOpen ? (
                  <div className="absolute right-0 top-full pt-[8px] z-50">
                    <div className="flex items-center gap-[8px] rounded-[8px] border border-[#e5e7eb] bg-white p-[10px] shadow-[0_10px_20px_rgba(0,0,0,0.15)]">
                      <a
                        href="mailto:support@custom365d.com"
                        title="Mail"
                        aria-label="Email support"
                        className="inline-flex h-[40px] w-[40px] items-center justify-center rounded-full border border-[#ddd] bg-[#fafafa] text-[#111] hover:bg-[#333] hover:text-white transition-colors"
                      >
                        <svg fill="none" height="22" viewBox="0 0 24 24" width="22">
                          <path
                            d="M4 4H20C21.1 4 22 4.9 22 6V18C22 19.1 21.1 20 20 20H4C2.9 20 2 19.1 2 18V6C2 4.9 2.9 4 4 4Z"
                            stroke="currentColor"
                            strokeLinecap="round"
                            strokeLinejoin="round"
                            strokeWidth="2"
                          />
                          <polyline
                            points="22,6 12,13 2,6"
                            stroke="currentColor"
                            strokeLinecap="round"
                            strokeLinejoin="round"
                            strokeWidth="2"
                          />
                        </svg>
                      </a>
                      <a
                        href="sms:+16173097363"
                        title="SMS"
                        aria-label="Send SMS"
                        className="inline-flex h-[40px] w-[40px] items-center justify-center rounded-full border border-[#ddd] bg-[#fafafa] text-[#111] hover:bg-[#333] hover:text-white transition-colors"
                      >
                        <svg fill="none" height="22" viewBox="0 0 24 24" width="22">
                          <path
                            d="M21 11.5C21.0034 12.8199 20.6951 14.1219 20.1 15.3C19.3944 16.7118 18.3098 17.8992 16.9674 18.7293C15.6251 19.5594 14.0782 19.9994 12.5 20C11.1801 20.0035 9.87812 19.6951 8.7 19.1L3 21L4.9 15.3C4.30493 14.1219 3.99656 12.8199 4 11.5C4.00061 9.92179 4.44061 8.37488 5.27072 7.03258C6.10083 5.69028 7.28825 4.6056 8.7 3.90003C9.87812 3.30496 11.1801 2.99659 12.5 3.00003H13C15.0843 3.11502 17.053 3.99479 18.5291 5.47089C20.0052 6.94699 20.885 8.91568 21 11V11.5Z"
                            stroke="currentColor"
                            strokeLinecap="round"
                            strokeLinejoin="round"
                            strokeWidth="2"
                          />
                        </svg>
                      </a>
                      <a
                        href="tel:+16173097891"
                        title="Call us"
                        aria-label="Call support"
                        className="inline-flex h-[40px] w-[40px] items-center justify-center rounded-full border border-[#ddd] bg-[#fafafa] text-[#111] hover:bg-[#333] hover:text-white transition-colors"
                      >
                        <svg fill="none" height="22" viewBox="-3 -3 30 30" width="22">
                          <path
                            d="M22 16.92v3a2 2 0 0 1-2.18 2 19.79 19.79 0 0 1-8.63-3.07 19.5 19.5 0 0 1-6-6 19.79 19.79 0 0 1-3.07-8.67A2 2 0 0 1 4.11 2h3a2 2 0 0 1 2 1.72 12.84 12.84 0 0 0 .7 2.81 2 2 0 0 1-.45 2.11L8.09 9.91a16 16 0 0 0 6 6l1.27-1.27a2 2 0 0 1 2.11-.45 12.84 12.84 0 0 0 2.81.7A2 2 0 0 1 22 16.92z"
                            fill="currentColor"
                          />
                        </svg>
                      </a>
                    </div>
                  </div>
                ) : null}
              </div>

              {/* Search Icon */}
              <button
                type="button"
                onClick={() => setSearchOpen(true)}
                aria-label="Search"
                title="Search"
                className="inline-flex items-center justify-center w-[28px] md:w-[30px] h-[30px] text-[#111111] hover:opacity-70 transition-opacity cursor-pointer"
              >
                <svg
                  aria-hidden="true"
                  viewBox="0 0 24 24"
                  fill="currentColor"
                  className="w-full h-auto block"
                >
                  <path d="M13 5c-3.3 0-6 2.7-6 6 0 1.4.5 2.7 1.3 3.7l-3.8 3.8 1.1 1.1 3.8-3.8c1 .8 2.3 1.3 3.7 1.3 3.3 0 6-2.7 6-6S16.3 5 13 5zm0 10.5c-2.5 0-4.5-2-4.5-4.5s2-4.5 4.5-4.5 4.5 2 4.5 4.5-2 4.5-4.5 4.5z" />
                </svg>
              </button>

              {/* Account Icon (/account) */}
              <Link
                href="/account"
                aria-label="My account"
                title="My account"
                className="inline-flex items-center justify-center w-[28px] md:w-[30px] h-[30px] md:ml-[5px] text-[#111111] hover:opacity-70 transition-opacity"
              >
                <svg
                  aria-hidden="true"
                  viewBox="0 0 24 24"
                  fill="currentColor"
                  className="w-full h-auto block"
                >
                  <path
                    clipRule="evenodd"
                    fillRule="evenodd"
                    d="M7.25 16.437a6.5 6.5 0 1 1 9.5 0V16A2.75 2.75 0 0 0 14 13.25h-4A2.75 2.75 0 0 0 7.25 16v.437Zm1.5 1.193a6.47 6.47 0 0 0 3.25.87 6.47 6.47 0 0 0 3.25-.87V16c0-.69-.56-1.25-1.25-1.25h-4c-.69 0-1.25.56-1.25 1.25v1.63ZM4 12a8 8 0 1 1 16 0 8 8 0 0 1-16 0Zm10-2a2 2 0 1 1-4 0 2 2 0 0 1 4 0Z"
                  />
                </svg>
              </Link>

              {/* Shopping Cart Icon (Opens Radix Bag Drawer ready for Step 2C) */}
              <button
                type="button"
                onClick={() => setBagOpen(true)}
                aria-label="Shopping cart"
                title="Shopping cart"
                className="inline-flex items-center justify-center p-[6px] md:p-[8px] text-[#111111] hover:opacity-70 transition-opacity cursor-pointer"
              >
                <svg
                  aria-hidden="true"
                  fill="currentColor"
                  height="26"
                  viewBox="0 0 32 32"
                  width="26"
                  className="block"
                >
                  <circle cx="12.667" cy="24.667" r="2" />
                  <circle cx="23.333" cy="24.667" r="2" />
                  <path
                    clipRule="evenodd"
                    fillRule="evenodd"
                    d="M9.285 10.036a1 1 0 0 1 .776-.37h15.272a1 1 0 0 1 .99 1.142l-1.333 9.333A1 1 0 0 1 24 21H12a1 1 0 0 1-.98-.797L9.083 10.87a1 1 0 0 1 .203-.834m2.005 1.63L12.814 19h10.319l1.047-7.333z"
                  />
                  <path
                    clipRule="evenodd"
                    fillRule="evenodd"
                    d="M5.667 6.667a1 1 0 0 1 1-1h2.666a1 1 0 0 1 .984.82l.727 4a1 1 0 1 1-1.967.359l-.578-3.18H6.667a1 1 0 0 1-1-1"
                  />
                </svg>
              </button>
            </div>
          </div>
        </div>
      </header>

      {/* Mobile Navigation Drawer (.catMobileDrawer replica) */}
      <Drawer
        open={mobileMenuOpen}
        onOpenChange={setMobileMenuOpen}
        side="left"
        title="365D4U"
        hideHeader
      >
        <div className="flex flex-1 flex-col overflow-y-auto pt-[20px] pb-[48px]">
          <div className="flex items-center justify-between px-[25px] pb-[10px]">
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img
              src={BRAND_LOGO_URL}
              alt="Custom 365D"
              width={40}
              height={40}
              className="h-[40px] w-[40px] object-cover"
            />
            <button
              type="button"
              onClick={() => setMobileMenuOpen(false)}
              aria-label="Close menu"
              className="inline-flex h-8 w-8 items-center justify-center rounded-full text-[#111] hover:bg-[#f5f5f5] cursor-pointer"
            >
              <X className="h-4 w-4" strokeWidth={1.75} />
            </button>
          </div>

          {/* Mobile Contact Bar (Mail, SMS, Phone) */}
          <div className="flex items-center gap-[8px] px-[20px] py-[8px]">
            <a
              href="mailto:support@custom365d.com"
              title="Mail"
              aria-label="Mail"
              className="inline-flex h-[36px] w-[36px] items-center justify-center text-[#111]"
            >
              <svg fill="none" height="18" viewBox="0 0 24 24" width="18">
                <path
                  d="M4 4H20C21.1 4 22 4.9 22 6V18C22 19.1 21.1 20 20 20H4C2.9 20 2 19.1 2 18V6C2 4.9 2.9 4 4 4Z"
                  stroke="currentColor"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  strokeWidth="2"
                />
                <polyline
                  points="22,6 12,13 2,6"
                  stroke="currentColor"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  strokeWidth="2"
                />
              </svg>
            </a>
            <a
              href="sms:+16173097363"
              title="SMS"
              aria-label="SMS"
              className="inline-flex h-[36px] w-[36px] items-center justify-center text-[#111]"
            >
              <svg fill="none" height="18" viewBox="0 0 24 24" width="18">
                <path
                  d="M21 11.5C21.0034 12.8199 20.6951 14.1219 20.1 15.3C19.3944 16.7118 18.3098 17.8992 16.9674 18.7293C15.6251 19.5594 14.0782 19.9994 12.5 20C11.1801 20.0035 9.87812 19.6951 8.7 19.1L3 21L4.9 15.3C4.30493 14.1219 3.99656 12.8199 4 11.5C4.00061 9.92179 4.44061 8.37488 5.27072 7.03258C6.10083 5.69028 7.28825 4.6056 8.7 3.90003C9.87812 3.30496 11.1801 2.99659 12.5 3.00003H13C15.0843 3.11502 17.053 3.99479 18.5291 5.47089C20.0052 6.94699 20.885 8.91568 21 11V11.5Z"
                  stroke="currentColor"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  strokeWidth="2"
                />
              </svg>
            </a>
            <a
              href="tel:+16173097891"
              title="Call us"
              aria-label="Call us"
              className="inline-flex h-[36px] w-[36px] items-center justify-center text-[#111]"
            >
              <svg fill="none" height="18" viewBox="-3 -3 30 30" width="18">
                <path
                  d="M22 16.92v3a2 2 0 0 1-2.18 2 19.79 19.79 0 0 1-8.63-3.07 19.5 19.5 0 0 1-6-6 19.79 19.79 0 0 1-3.07-8.67A2 2 0 0 1 4.11 2h3a2 2 0 0 1 2 1.72 12.84 12.84 0 0 0 .7 2.81 2 2 0 0 1-.45 2.11L8.09 9.91a16 16 0 0 0 6 6l1.27-1.27a2 2 0 0 1 2.11-.45 12.84 12.84 0 0 0 2.81.7A2 2 0 0 1 22 16.92z"
                  fill="currentColor"
                />
              </svg>
            </a>
          </div>

          {/* Mobile Category Tree */}
          <nav aria-label="Mobile navigation" className="mt-1">
            <ul className="flex flex-col gap-[6px] m-0 p-0 list-none">
              {menuItems.map((item) => (
                <li key={item.key}>
                  <Link
                    href={item.href}
                    prefetch={false}
                    onClick={() => setMobileMenuOpen(false)}
                    className="block px-[25px] py-[10px] text-[14px] font-bold text-[#111] rounded-[8px] hover:bg-[#f5f5f5]"
                  >
                    {item.name}
                  </Link>
                  {!item.hideShopAll ? (
                    <Link
                      href={item.href}
                      prefetch={false}
                      onClick={() => setMobileMenuOpen(false)}
                      className="block px-[25px] py-[8px] text-[14px] font-normal text-[#4d4d4d] rounded-[8px] hover:bg-[#f5f5f5]"
                    >
                      Shop All
                    </Link>
                  ) : null}
                  {item.children.map((ch) => (
                    <Link
                      key={ch.slug}
                      href={ch.href}
                      prefetch={false}
                      onClick={() => setMobileMenuOpen(false)}
                      className="block px-[25px] py-[8px] text-[14px] font-normal text-[#4d4d4d] rounded-[8px] hover:bg-[#f5f5f5]"
                    >
                      {ch.name}
                    </Link>
                  ))}
                </li>
              ))}
            </ul>
          </nav>

          <div className="mt-6 mx-[25px] pt-4 border-t border-[#eeeeee] flex flex-col gap-2 text-[13px]">
            <Link
              href="/account"
              onClick={() => setMobileMenuOpen(false)}
              className="py-1.5 font-medium text-[#111] hover:underline"
            >
              My Account
            </Link>
            <Link
              href="/pay"
              onClick={() => setMobileMenuOpen(false)}
              className="py-1.5 font-medium text-[#4d4d4d] hover:text-[#111]"
            >
              Payment Card
            </Link>
          </div>
        </div>
      </Drawer>

      {/* Top Search Modal */}
      <Drawer
        open={searchOpen}
        onOpenChange={setSearchOpen}
        side="top"
        title="Search 365D4U Catalog"
        hideHeader
      >
        <div className="mx-auto w-full max-w-4xl px-4 sm:px-6 py-6 sm:py-8">
          <div className="flex items-center justify-between gap-4 mb-4">
            <p className="text-[12px] font-semibold uppercase tracking-[0.12em] text-[#666]">
              Search 365D4U Jewelry
            </p>
            <button
              type="button"
              onClick={() => setSearchOpen(false)}
              aria-label="Close search"
              className="inline-flex h-8 w-8 items-center justify-center rounded-full text-[#111] hover:bg-[#f5f5f5] cursor-pointer"
            >
              <X className="h-4 w-4" strokeWidth={1.75} />
            </button>
          </div>

          <form onSubmit={handleSearchSubmit} className="flex items-center gap-2.5">
            <div className="relative flex-1">
              <Search
                className="pointer-events-none absolute left-4 top-1/2 -translate-y-1/2 h-4 w-4 text-[#737373]"
                strokeWidth={1.75}
              />
              <input
                type="search"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Search Cuban chains, custom pendants, rings..."
                autoFocus
                className="w-full rounded-full border border-[#d4d4d4] bg-[#f8f8f8] pl-11 pr-4 py-3 text-sm text-[#111] placeholder:text-[#8c8c8c] focus:border-[#111] focus:bg-white focus:outline-none transition-colors"
              />
            </div>
            <button
              type="submit"
              className="rounded-full bg-[#111] px-6 py-3 text-sm font-medium text-white hover:bg-[#333] transition-colors cursor-pointer shrink-0"
            >
              Search
            </button>
          </form>

          <div className="mt-4 flex flex-wrap items-center gap-2">
            <span className="text-[11px] font-medium uppercase tracking-[0.1em] text-[#8c8c8c] mr-1">
              Popular:
            </span>
            {QUICK_SEARCH_TERMS.map((term) => (
              <button
                key={term}
                type="button"
                onClick={() => {
                  setSearchOpen(false)
                  router.push(`/search?q=${encodeURIComponent(term)}`)
                }}
                className="rounded-full border border-[#e5e5e5] bg-white px-3 py-1 text-xs font-medium text-[#333] hover:border-[#111] hover:text-[#111] transition-colors cursor-pointer"
              >
                {term}
              </button>
            ))}
          </div>
        </div>
      </Drawer>

      {/* Slide-out Shopping Bag Drawer (Radix Dialog, ready for Step 2C Cart) */}
      <Drawer
        open={bagOpen}
        onOpenChange={setBagOpen}
        side="right"
        title="Your shopping bag"
        description="Shipping calculated at checkout."
      >
        <div className="flex flex-1 flex-col justify-between p-6">
          <div className="flex flex-1 flex-col items-center justify-center text-center py-10 space-y-4">
            <div className="flex h-14 w-14 items-center justify-center rounded-full bg-[#f5f5f5] text-[#111]">
              <ShoppingBag className="h-6 w-6" strokeWidth={1.6} />
            </div>
            <div className="space-y-1.5 max-w-xs">
              <p className="text-base font-semibold text-[#111]">
                Your bag is empty.
              </p>
              <p className="text-xs text-[#666] leading-relaxed">
                Explore custom fine jewelry, signature designs, or open your payment card link.
              </p>
            </div>
            <div className="flex flex-col w-full max-w-[260px] gap-2.5 pt-2">
              <ButtonLink
                href="/shop"
                variant="primary"
                size="md"
                fullWidth
                onClick={() => setBagOpen(false)}
              >
                Continue shopping
              </ButtonLink>
              <ButtonLink
                href="/pay"
                variant="secondary"
                size="md"
                fullWidth
                onClick={() => setBagOpen(false)}
              >
                Open Payment Card
              </ButtonLink>
            </div>
          </div>

          <div className="border-t border-[#e8e8e8] pt-4 text-[12px] text-[#666]">
            <p className="font-medium text-[#111]">
              24/7 Support · 1.5 Years Free Warranty
            </p>
            <p className="mt-0.5">
              Questions? Email support@custom365d.com
            </p>
          </div>
        </div>
      </Drawer>
    </>
  )
}
