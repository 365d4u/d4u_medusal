/**
 * Static route-level loading skeleton for `/shop`:
 * - Zero data dependencies (enables instant transition & bounded partial prefetch)
 * - Strictly solid `#FFFFFF` / `#F7F6F3` / `#ECE9E2` surfaces, zero glassmorphism
 * - Matches `CatalogBrowseView` geometry (1340px canvas, compact header, sort bar, 2/3/4-col cards)
 * - Respects `prefers-reduced-motion` via `motion-reduce:animate-none`
 */
export default function ShopLoading() {
  return (
    <main
      id="main-content"
      data-shop-loading-skeleton="true"
      aria-busy="true"
      aria-label="Loading catalog"
      className="w-full bg-white text-[#111111]"
    >
      <div className="mx-auto max-w-[1340px] px-4 sm:px-5 pt-5 pb-24 sm:pt-6 sm:pb-28">
        {/* Breadcrumb Skeleton */}
        <div className="mb-3.5 sm:mb-4 flex items-center gap-2 h-[19px]">
          <div className="h-3 w-10 rounded-full bg-[#ece9e2] animate-pulse motion-reduce:animate-none" />
          <span aria-hidden="true" className="text-[12.5px] text-[#d4d0c8]">
            /
          </span>
          <div className="h-3 w-12 rounded-full bg-[#ece9e2] animate-pulse motion-reduce:animate-none" />
        </div>

        {/* Compact Page Header Skeleton */}
        <header className="mb-4 sm:mb-5 space-y-2">
          <div className="h-3 w-28 rounded-full bg-[#ece9e2] animate-pulse motion-reduce:animate-none" />
          <div className="flex flex-col sm:flex-row sm:items-end sm:justify-between gap-2.5">
            <div className="h-9 sm:h-10 w-56 sm:w-72 rounded-lg bg-[#ece9e2] animate-pulse motion-reduce:animate-none" />
            <div className="h-4 w-32 rounded-full bg-[#f7f6f3] animate-pulse motion-reduce:animate-none" />
          </div>
          <div className="h-4 w-full max-w-xl rounded-full bg-[#f7f6f3] animate-pulse motion-reduce:animate-none" />
        </header>

        {/* Slim Count + Sort Bar Skeleton */}
        <div className="flex items-center justify-between gap-3 border-y border-[#e5e5e5] py-2.5">
          <div className="h-4 w-20 rounded-full bg-[#ece9e2] animate-pulse motion-reduce:animate-none" />
          <div className="flex items-center gap-2">
            <div className="h-3.5 w-12 rounded-full bg-[#f7f6f3] animate-pulse motion-reduce:animate-none" />
            <div className="h-8 w-36 rounded-full border border-[#ece9e2] bg-[#f7f6f3] animate-pulse motion-reduce:animate-none" />
          </div>
        </div>

        {/* 2 / 3 / 4 Column Waterfall Card Grid Skeleton */}
        <div className="mt-5 sm:mt-6 grid grid-cols-2 md:grid-cols-3 lg:grid-cols-4 gap-3.5 sm:gap-4 lg:gap-5">
          {Array.from({ length: 8 }).map((_, idx) => (
            <div
              key={idx}
              className="rounded-2xl border border-[#ece9e2] bg-white overflow-hidden flex flex-col"
            >
              <div className="aspect-square w-full bg-[#f7f6f3] animate-pulse motion-reduce:animate-none" />
              <div className="p-3 sm:p-3.5 space-y-2">
                <div className="h-3.5 w-5/6 rounded bg-[#ece9e2] animate-pulse motion-reduce:animate-none" />
                <div className="h-3.5 w-2/3 rounded bg-[#f7f6f3] animate-pulse motion-reduce:animate-none" />
                <div className="h-4 w-24 rounded bg-[#ece9e2] animate-pulse motion-reduce:animate-none" />
              </div>
            </div>
          ))}
        </div>
      </div>
    </main>
  )
}
