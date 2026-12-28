import Link from 'next/link'
import { ArrowLeft, ArrowRight, Clock, Tag } from 'lucide-react'
import {
  EditorialCallout,
  EditorialFigure,
  EditorialVideoFigure,
} from '@/components/editorial/EditorialBlocks'
import { EditorialPageShell } from '@/components/editorial/EditorialPageShell'
import { SafeMediaImage } from '@/components/storefront/SafeMediaImage'
import { BLOG_ARTICLES, type BlogArticle } from '@/content/pages/blog'
import { toSafeImageUrl } from '@/lib/media-url'

export interface BlogArticleViewProps {
  article: BlogArticle
}

export function BlogArticleView({ article }: BlogArticleViewProps) {
  const related = BLOG_ARTICLES.filter((item) => item.slug !== article.slug)
  const coverUrl = toSafeImageUrl(article.coverImage)

  return (
    <EditorialPageShell
      eyebrow={article.category}
      title={article.title}
      subtitle={article.excerpt}
      breadcrumbs={[
        { label: 'Home', href: '/' },
        { label: 'Blog', href: '/blog' },
        { label: article.title },
      ]}
      maxWidth="narrow"
    >
      <article className="mx-auto max-w-[760px]">
        {/* Article Metadata Strip */}
        <div className="mb-8 flex flex-wrap items-center justify-between gap-3 border-b border-[#EFEFEF] pb-5 text-[13px] text-[#666666]">
          <div className="flex flex-wrap items-center gap-4">
            <span className="inline-flex items-center gap-1.5 font-medium text-[#111111]">
              <Tag aria-hidden="true" className="h-3.5 w-3.5 text-[#737373]" />
              {article.category}
            </span>
            <span className="inline-flex items-center gap-1.5">
              <Clock aria-hidden="true" className="h-3.5 w-3.5 text-[#737373]" />
              {article.readTime}
            </span>
            <span>By 365D4U Editorial Atelier</span>
          </div>
          <Link
            href="/blog"
            prefetch={false}
            className="inline-flex items-center gap-1.5 text-[13px] font-medium text-[#111111] no-underline hover:underline underline-offset-4"
          >
            <ArrowLeft aria-hidden="true" className="h-3.5 w-3.5" />
            <span>Back to all articles</span>
          </Link>
        </div>

        {/* Cover Image */}
        {coverUrl ? (
          <div className="mb-9 overflow-hidden rounded-2xl border border-[#E5E5E5] bg-[#F8F9FA]">
            <div className="aspect-[16/9] w-full overflow-hidden bg-[#F5F5F5]">
              <SafeMediaImage
                src={coverUrl}
                alt={article.coverAlt}
                className="h-full w-full object-cover block"
                loading="eager"
              />
            </div>
          </div>
        ) : null}

        {/* Structured Article Body */}
        <div className="space-y-5 text-[15px] sm:text-[16px] leading-[1.78] text-[#2B2B2B]">
          {article.blocks.map((block, index) => {
            if (block.type === 'heading') {
              return (
                <h2
                  key={index}
                  className="mt-9 mb-3 text-[21px] sm:text-[24px] font-semibold tracking-[-0.02em] leading-[1.25] text-[#0B0B0B]"
                >
                  {block.text}
                </h2>
              )
            }
            if (block.type === 'subheading') {
              return (
                <h3
                  key={index}
                  className="mt-6 mb-2 text-[17px] sm:text-[18px] font-semibold tracking-[-0.01em] text-[#0B0B0B]"
                >
                  {block.text}
                </h3>
              )
            }
            if (block.type === 'paragraph') {
              const cls =
                block.emphasis === 'lead'
                  ? 'm-0 text-[16px] sm:text-[17px] leading-[1.75] text-[#1F1F1F] font-normal'
                  : block.emphasis === 'strong'
                    ? 'm-0 font-semibold text-[#0B0B0B]'
                    : 'm-0'
              return (
                <p key={index} className={cls}>
                  {block.text}
                </p>
              )
            }
            if (block.type === 'list') {
              if (block.ordered) {
                return (
                  <ol
                    key={index}
                    className="my-4 pl-5 space-y-2.5 list-decimal marker:text-[#737373] marker:font-medium"
                  >
                    {block.items.map((item, idx) => (
                      <li key={idx} className="pl-1">
                        {item}
                      </li>
                    ))}
                  </ol>
                )
              }
              return (
                <ul
                  key={index}
                  className="my-4 pl-5 space-y-2.5 list-disc marker:text-[#999999]"
                >
                  {block.items.map((item, idx) => (
                    <li key={idx} className="pl-1">
                      {item}
                    </li>
                  ))}
                </ul>
              )
            }
            if (block.type === 'callout') {
              return (
                <div key={index} className="my-6">
                  <EditorialCallout tone={block.tone} title={block.title}>
                    <p className="m-0">{block.text}</p>
                  </EditorialCallout>
                </div>
              )
            }
            if (block.type === 'image') {
              return (
                <EditorialFigure
                  key={index}
                  src={block.src}
                  alt={block.alt}
                  caption={block.caption}
                  aspectClass="aspect-[4/3]"
                />
              )
            }
            if (block.type === 'video') {
              return (
                <EditorialVideoFigure
                  key={index}
                  src={block.src}
                  caption={block.caption}
                />
              )
            }
            return null
          })}
        </div>

        {/* Helpful Next Links */}
        <div className="mt-12 rounded-2xl border border-[#E5E5E5] bg-[#F8F9FA] p-6 sm:p-7">
          <p className="m-0 text-[11px] font-semibold uppercase tracking-[0.12em] text-[#737373]">
            Ready to Commission?
          </p>
          <h2 className="mt-1.5 mb-2 text-[19px] font-semibold tracking-[-0.015em] text-[#0B0B0B]">
            Explore our custom process or talk to a designer
          </h2>
          <p className="m-0 text-[14px] leading-[1.6] text-[#595959]">
            Start with a $100 design deposit and receive custom previews, 3D mock-ups, and
            weekly production videos before final shipping.
          </p>
          <div className="mt-4 flex flex-wrap gap-3">
            <Link
              href="/custom-jewelry-process"
              prefetch={false}
              className="inline-flex items-center gap-1.5 rounded-full bg-[#0B0B0B] px-4 py-2 text-[13px] font-medium text-white no-underline hover:bg-[#262626] transition-colors"
            >
              <span>Custom Jewelry Process</span>
              <ArrowRight aria-hidden="true" className="h-3.5 w-3.5" />
            </Link>
            <Link
              href="/faqs"
              prefetch={false}
              className="inline-flex items-center gap-1.5 rounded-full border border-[#D4D4D4] bg-white px-4 py-2 text-[13px] font-medium text-[#111111] no-underline hover:border-[#0B0B0B] transition-colors"
            >
              <span>Read FAQs</span>
            </Link>
            <Link
              href="/contact"
              prefetch={false}
              className="inline-flex items-center gap-1.5 rounded-full border border-[#D4D4D4] bg-white px-4 py-2 text-[13px] font-medium text-[#111111] no-underline hover:border-[#0B0B0B] transition-colors"
            >
              <span>Contact Atelier</span>
            </Link>
          </div>
        </div>

        {/* Related Articles */}
        <section aria-label="More from the 365D4U Journal" className="mt-12 pt-10 border-t border-[#E5E5E5]">
          <div className="flex items-center justify-between gap-4 mb-6">
            <h2 className="m-0 text-[20px] font-semibold tracking-[-0.02em] text-[#0B0B0B]">
              More from the Journal
            </h2>
            <Link
              href="/blog"
              prefetch={false}
              className="text-[13px] font-medium text-[#525252] hover:text-[#0B0B0B] no-underline"
            >
              View all →
            </Link>
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
            {related.map((item) => (
              <Link
                key={item.slug}
                href={item.path}
                prefetch={false}
                className="group flex flex-col rounded-xl border border-[#E5E5E5] bg-white p-4 no-underline hover:border-[#0B0B0B] transition-colors"
              >
                <span className="text-[11px] font-semibold uppercase tracking-[0.1em] text-[#737373]">
                  {item.category}
                </span>
                <span className="mt-2 text-[14px] font-semibold leading-[1.4] text-[#0B0B0B] group-hover:underline underline-offset-4">
                  {item.title}
                </span>
                <span className="mt-auto pt-3 text-[12px] text-[#737373]">
                  {item.readTime}
                </span>
              </Link>
            ))}
          </div>
        </section>
      </article>
    </EditorialPageShell>
  )
}
