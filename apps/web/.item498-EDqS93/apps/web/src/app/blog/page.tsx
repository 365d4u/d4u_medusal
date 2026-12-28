import type { Metadata } from 'next'
import Link from 'next/link'
import { ArrowRight, Clock } from 'lucide-react'
import { EditorialPageShell } from '@/components/editorial/EditorialPageShell'
import { SafeMediaImage } from '@/components/storefront/SafeMediaImage'
import { BLOG_ARTICLES } from '@/content/pages/blog'
import { buildEditorialMetadata } from '@/lib/editorial-metadata'
import { toSafeImageUrl } from '@/lib/media-url'

export const metadata: Metadata = buildEditorialMetadata({
  path: '/blog',
  title: 'Journal & Craftsmanship Blog',
  description:
    'Read 365D4U craftsmanship guides on moissanite pendant optics, Canvas Champion Rings, dental impression molding, and comfortable grillz fitting.',
})

export default function BlogIndexPage() {
  return (
    <EditorialPageShell
      eyebrow="365D4U Editorial Journal"
      title="Craftsmanship & Care Guides"
      subtitle="Inside our bespoke jewelry atelier—practical guides on moissanite brilliance, custom ring architecture, dental impressions, and achieving a secure grillz fit."
      breadcrumbs={[
        { label: 'Home', href: '/' },
        { label: 'Blog' },
      ]}
      maxWidth="wide"
    >
      <div className="grid grid-cols-1 md:grid-cols-2 gap-6 sm:gap-7">
        {BLOG_ARTICLES.map((article) => {
          const coverSrc = toSafeImageUrl(article.coverImage)
          return (
            <article
              key={article.slug}
              className="group flex flex-col overflow-hidden rounded-2xl border border-[#E5E5E5] bg-white hover:border-[#0B0B0B] hover:shadow-[0_8px_28px_rgba(0,0,0,0.06)] transition-all"
            >
              <Link
                href={article.path}
                prefetch={false}
                className="block aspect-[16/10] w-full overflow-hidden bg-[#F8F9FA] border-b border-[#EFEFEF]"
              >
                {coverSrc ? (
                  <SafeMediaImage
                    src={coverSrc}
                    alt={article.coverAlt}
                    className="h-full w-full object-cover block transition-transform duration-500 group-hover:scale-[1.03]"
                    loading="lazy"
                  />
                ) : null}
              </Link>

              <div className="flex flex-1 flex-col p-6">
                <div className="flex flex-wrap items-center gap-3 text-[12px] text-[#737373]">
                  <span className="rounded-full border border-[#E5E5E5] bg-[#F8F9FA] px-2.5 py-0.5 font-semibold uppercase tracking-[0.08em] text-[#525252]">
                    {article.category}
                  </span>
                  <span className="inline-flex items-center gap-1">
                    <Clock aria-hidden="true" className="h-3.5 w-3.5" />
                    {article.readTime}
                  </span>
                </div>

                <h2 className="mt-3.5 mb-2.5 text-[20px] sm:text-[22px] font-semibold tracking-[-0.02em] leading-[1.3] text-[#0B0B0B]">
                  <Link
                    href={article.path}
                    prefetch={false}
                    className="text-[#0B0B0B] no-underline group-hover:underline underline-offset-4"
                  >
                    {article.title}
                  </Link>
                </h2>

                <p className="m-0 text-[14.5px] leading-[1.65] text-[#525252]">
                  {article.excerpt}
                </p>

                <div className="mt-auto pt-5">
                  <Link
                    href={article.path}
                    prefetch={false}
                    className="inline-flex items-center gap-1.5 text-[14px] font-semibold text-[#0B0B0B] no-underline group-hover:underline underline-offset-4"
                  >
                    <span>Read article</span>
                    <ArrowRight aria-hidden="true" className="h-4 w-4" />
                  </Link>
                </div>
              </div>
            </article>
          )
        })}
      </div>
    </EditorialPageShell>
  )
}
