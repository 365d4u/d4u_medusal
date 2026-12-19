'use client'

import { useEffect, useState, type FormEvent } from 'react'
import { useRouter } from 'next/navigation'
import { Search, X } from 'lucide-react'
import {
  navigateRespectingPrivacyBoundary,
  trackSearch,
  willTriggerHardPrivacyNavigation,
} from '@/lib/tracking'

export interface SearchBarClientProps {
  initialQuery: string
}

export function SearchBarClient({ initialQuery }: SearchBarClientProps) {
  const router = useRouter()
  const [query, setQuery] = useState(initialQuery)

  useEffect(() => {
    setQuery(initialQuery)
  }, [initialQuery])

  const handleSubmit = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault()
    const trimmed = query.trim()
    if (trimmed) {
      const targetHref = `/search?q=${encodeURIComponent(trimmed)}`
      if (
        typeof willTriggerHardPrivacyNavigation === 'function' &&
        typeof navigateRespectingPrivacyBoundary === 'function' &&
        willTriggerHardPrivacyNavigation(targetHref)
      ) {
        navigateRespectingPrivacyBoundary(targetHref, (href) => router.push(href))
        return
      }
      trackSearch({
        query: trimmed,
        pageType: 'search_bar',
        fromFormSubmit: true,
        targetPath: '/search',
      })
      router.push(targetHref)
    } else {
      router.push('/search')
    }
  }

  return (
    <form
      onSubmit={handleSubmit}
      role="search"
      aria-label="Search 365D4U catalog"
      className="flex flex-col sm:flex-row items-stretch sm:items-center gap-2.5 max-w-2xl"
    >
      <div className="relative flex-1">
        <Search
          className="pointer-events-none absolute left-4 top-1/2 -translate-y-1/2 h-4 w-4 text-[#737373]"
          strokeWidth={1.75}
        />
        <input
          type="search"
          name="q"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder="Search Cuban chains, custom pendants, rings, SKU..."
          maxLength={120}
          className="w-full rounded-full border border-[#d4d4d4] bg-[#f8f9fa] pl-11 pr-10 py-3 text-[14px] text-[#111111] placeholder:text-[#8c8c8c] focus:border-[#111111] focus:bg-white focus:outline-none transition-colors"
        />
        {query ? (
          <button
            type="button"
            onClick={() => {
              setQuery('')
              router.push('/search')
            }}
            aria-label="Clear search query"
            className="absolute right-3 top-1/2 -translate-y-1/2 inline-flex h-6 w-6 items-center justify-center rounded-full text-[#737373] hover:bg-[#e5e5e5] hover:text-[#111111] cursor-pointer"
          >
            <X className="h-3.5 w-3.5" strokeWidth={2} />
          </button>
        ) : null}
      </div>
      <button
        type="submit"
        className="rounded-full bg-[#111111] px-7 py-3 text-[14px] font-medium text-white hover:bg-[#333333] transition-colors cursor-pointer shrink-0"
      >
        Search
      </button>
    </form>
  )
}
