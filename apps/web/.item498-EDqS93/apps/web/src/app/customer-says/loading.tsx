/**
 * Static route-level loading skeleton for `/customer-says`:
 * - Zero data dependencies (enables instant transition & bounded partial prefetch)
 * - Strictly solid `#FFFFFF` / `#F7F6F3` / `#ECE9E2` surfaces, zero glassmorphism
 * - Matches `CustomerSaysPage` geometry (1200px container, header, filter toolbar, 3-col review grid)
 * - Respects `prefers-reduced-motion` via `motion-reduce:animate-none`
 */
export default function CustomerSaysLoading() {
  return (
    <main
      id="main-content"
      data-reviews-loading-skeleton="true"
      aria-busy="true"
      aria-label="Loading customer reviews"
      className="w-full bg-white text-[#111111]"
    >
      <div className="mx-auto max-w-[1200px] px-4 sm:px-6 lg:px-8 pt-6 pb-20 sm:pt-8">
        {/* Breadcrumb Skeleton */}
        <div className="mb-5 flex items-center gap-2 h-[19px]">
          <div className="h-3 w-10 rounded-full bg-[#ece9e2] animate-pulse motion-reduce:animate-none" />
          <span aria-hidden="true" className="text-[12.5px] text-[#d4d0c8]">
            /
          </span>
          <div className="h-3 w-28 rounded-full bg-[#ece9e2] animate-pulse motion-reduce:animate-none" />
        </div>

        {/* Page Header Skeleton */}
        <header className="mb-8 space-y-2.5">
          <div className="h-3 w-36 rounded-full bg-[#ece9e2] animate-pulse motion-reduce:animate-none" />
          <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-3">
            <div className="h-9 sm:h-11 w-52 sm:w-64 rounded-lg bg-[#ece9e2] animate-pulse motion-reduce:animate-none" />
            <div className="h-4 w-36 rounded-full bg-[#f7f6f3] animate-pulse motion-reduce:animate-none" />
          </div>
          <div className="h-4 w-full max-w-2xl rounded-full bg-[#f7f6f3] animate-pulse motion-reduce:animate-none" />
        </header>

        {/* Rating Filter + Sort + CTA Toolbar Skeleton */}
        <div className="mb-7 flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-[#ece9e2] bg-[#f7f6f3] p-4">
          <div className="flex flex-wrap items-center gap-2">
            {Array.from({ length: 4 }).map((_, idx) => (
              <div
                key={idx}
                className="h-8 w-20 rounded-full bg-[#ece9e2] animate-pulse motion-reduce:animate-none"
              />
            ))}
          </div>
          <div className="flex items-center gap-2.5">
            <div className="h-9 w-36 rounded-full bg-[#ece9e2] animate-pulse motion-reduce:animate-none" />
            <div className="h-9 w-32 rounded-full bg-[#111111]/15 animate-pulse motion-reduce:animate-none" />
          </div>
        </div>

        {/* Review Cards Grid Skeleton */}
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-5">
          {Array.from({ length: 6 }).map((_, idx) => (
            <div
              key={idx}
              className="rounded-2xl border border-[#ece9e2] bg-white p-5 flex flex-col justify-between gap-4"
            >
              <div className="space-y-3">
                <div className="aspect-square w-full rounded-xl bg-[#f7f6f3] animate-pulse motion-reduce:animate-none" />
                <div className="h-3.5 w-24 rounded-full bg-[#ece9e2] animate-pulse motion-reduce:animate-none" />
                <div className="h-4 w-3/4 rounded bg-[#ece9e2] animate-pulse motion-reduce:animate-none" />
                <div className="space-y-1.5">
                  <div className="h-3.5 w-full rounded bg-[#f7f6f3] animate-pulse motion-reduce:animate-none" />
                  <div className="h-3.5 w-5/6 rounded bg-[#f7f6f3] animate-pulse motion-reduce:animate-none" />
                </div>
              </div>
              <div className="pt-3 border-t border-[#ece9e2] flex items-center justify-between">
                <div className="h-3.5 w-24 rounded bg-[#ece9e2] animate-pulse motion-reduce:animate-none" />
                <div className="h-3 w-16 rounded bg-[#f7f6f3] animate-pulse motion-reduce:animate-none" />
              </div>
            </div>
          ))}
        </div>
      </div>
    </main>
  )
}
