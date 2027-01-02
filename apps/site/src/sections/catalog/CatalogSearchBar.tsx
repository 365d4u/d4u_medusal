import { useEffect, useState, type SyntheticEvent } from 'react'
import { Search, X } from 'lucide-react'

export interface CatalogSearchBarProps {
  initialQuery: string
}

export default function CatalogSearchBar({ initialQuery }: CatalogSearchBarProps) {
  const [query, setQuery] = useState(initialQuery)

  useEffect(() => {
    setQuery(initialQuery)
  }, [initialQuery])

  const handleSubmit = (event: SyntheticEvent<HTMLFormElement>) => {
    event.preventDefault()
    const trimmed = query.trim()
    window.location.assign(trimmed ? `/search?q=${encodeURIComponent(trimmed)}` : '/search')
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
          aria-hidden="true"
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
          className="w-full rounded-full border border-[#d4d4d4] bg-[#f8f9fa] pl-11 pr-10 py-3 text-[14px] text-[#111111] placeholder:text-[#8c8c8c] focus:border-[#0B0B0B] focus:bg-white focus:outline-none transition-colors"
        />
        {query ? (
          <button
            type="button"
            onClick={() => {
              setQuery('')
              window.location.assign('/search')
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
        className="rounded-full bg-[#0B0B0B] px-7 py-3 text-[14px] font-medium text-white hover:bg-[#2a2a2a] transition-colors cursor-pointer shrink-0"
      >
        Search
      </button>
    </form>
  )
}
