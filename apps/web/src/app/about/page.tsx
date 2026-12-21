import { TrackedContactLink } from '@/components/tracking/TrackedContactLink'
import type { Metadata } from 'next'
import Link from 'next/link'
import { ArrowRight, Award, Gem, ShieldCheck } from 'lucide-react'
import { EditorialSection } from '@/components/editorial/EditorialBlocks'
import { EditorialPageShell } from '@/components/editorial/EditorialPageShell'
import { SafeMediaImage } from '@/components/storefront/SafeMediaImage'
import { ABOUT_PILLARS, CRAFTSMANSHIP_SETTING_SHOWCASE } from '@/content/pages/brand'
import { SITE_CONTACT_CONFIG } from '@/content/pages/contact-config'
import { VERIFIED_EDITORIAL_MEDIA } from '@/content/pages/editorial-routes'
import { buildEditorialMetadata } from '@/lib/editorial-metadata'
import { toSafeImageUrl } from '@/lib/media-url'

export const metadata: Metadata = buildEditorialMetadata({
  path: '/about',
  title: 'About 365D4U | Custom365D',
  description:
    'Learn the story behind 365D4U | Custom365D (operated by Masterpiece Innovation Design Co., Limited) — crafting accessible, meaningful VVS moissanite and precious-metal custom jewelry.',
})

export default function AboutPage() {
  const emblemUrl = toSafeImageUrl(VERIFIED_EDITORIAL_MEDIA.brandEmblem)

  return (
    <EditorialPageShell
      eyebrow="Our Story & Atelier"
      title="About 365D4U | Custom365D"
      subtitle="365 days every year devoted to custom pieces—making meaningful, high-grade bespoke fine jewelry genuinely accessible."
      breadcrumbs={[
        { label: 'Home', href: '/' },
        { label: 'Information', href: '/about' },
        { label: 'About' },
      ]}
      highlights={[
        {
          label: 'Brand Commitment',
          value: '365 Days / Year',
          note: 'Dedicated exclusively to custom jewelry',
        },
        {
          label: 'Signature Customs',
          value: '~$1,000',
          note: 'Moissanite & 925 sterling silver accessible tier',
        },
        {
          label: 'Warranty Coverage',
          value: '1.5 Years',
          note: 'Backed by 24/7 North American client support',
        },
        {
          label: 'Operating Entity',
          value: 'Verified Studio',
          note: 'Masterpiece Innovation Design Co., Limited',
        },
      ]}
    >
      {/* Opening Gratitude & Brand Emblem */}
      <section className="mb-12 grid grid-cols-1 lg:grid-cols-[minmax(0,1fr)_320px] gap-8 items-center rounded-2xl border border-[#E5E5E5] bg-[#F8F9FA] p-6 sm:p-8">
        <div className="space-y-4">
          <p className="m-0 text-[11px] font-semibold uppercase tracking-[0.12em] text-[#737373]">
            A Note to Our Community
          </p>
          <p className="m-0 text-[16px] sm:text-[17px] leading-[1.72] text-[#1A1A1A]">
            Much gratitude to our customers and followers for every like, follow, message,
            and payment that has helped us reach our current stage. As you see, 365D4U is a
            very young team, and we believe every follower is a real supporter who is truly
            interested in getting high-quality custom pieces at an honest, affordable price.
          </p>
          <div className="pt-1 flex flex-wrap gap-3">
            <Link
              href="/custom-jewelry-process"
              prefetch={false}
              className="inline-flex items-center gap-1.5 rounded-full bg-[#0B0B0B] px-5 py-2.5 text-[13.5px] font-medium text-white no-underline hover:bg-[#262626] transition-colors"
            >
              <span>See How We Craft</span>
              <ArrowRight aria-hidden="true" className="h-3.5 w-3.5" />
            </Link>
            <Link
              href="/contact"
              prefetch={false}
              className="inline-flex items-center gap-1.5 rounded-full border border-[#D4D4D4] bg-white px-5 py-2.5 text-[13.5px] font-medium text-[#111111] no-underline hover:border-[#0B0B0B] transition-colors"
            >
              <span>Start a Conversation</span>
            </Link>
          </div>
        </div>

        {emblemUrl ? (
          <div className="mx-auto flex w-full max-w-[320px] items-center justify-center p-8 sm:p-10">
            <SafeMediaImage
              src={emblemUrl}
              alt="365D4U Custom Fine Jewelry Brand Emblem"
              className="block w-[170px] sm:w-[210px] max-w-full h-auto aspect-[512/467] object-contain"
              loading="eager"
            />
          </div>
        ) : null}
      </section>

      {/* Brand Narrative & Entity Trust */}
      <div className="max-w-[820px]">
        <EditorialSection id="company-brand" title="Company & Brand">
          <div className="rounded-xl border border-[#E5E5E5] bg-[#F8F9FA] p-5 flex items-start gap-3">
            <ShieldCheck aria-hidden="true" className="h-5 w-5 shrink-0 text-[#0B0B0B] mt-0.5" />
            <div className="space-y-2 text-[14.5px] leading-[1.68] text-[#333333]">
              <p className="m-0">
                <strong className="text-[#0B0B0B]">365D4U</strong> is operated by{' '}
                <strong className="text-[#0B0B0B]">
                  Masterpiece Innovation Design Co., Limited
                </strong>
                .
              </p>
              <p className="m-0">
                365D4U / Custom365D provides custom jewelry design, production updates,
                and after-sales support for customers in North America and worldwide.{' '}
                <strong className="text-[#0B0B0B]">365d4u.com</strong> is our official
                website. For help with an order, email{' '}
                <TrackedContactLink placement="about" href={SITE_CONTACT_CONFIG.email.href} className="underline">
                  {SITE_CONTACT_CONFIG.email.displayValue}
                </TrackedContactLink>
                .
              </p>
            </div>
          </div>
        </EditorialSection>

        <EditorialSection id="why-affordable-customs" title="Why We Focus on Affordable Customs">
          <p className="m-0">
            We believe every custom piece carries a special meaning, and we aim to complete
            it as faithfully as possible. Through conversations with customers, we noticed
            many people are unfamiliar with custom jewelry or unsure whether it is worth
            the investment, often assuming it costs far more than standard jewelry.
          </p>
          <p className="m-0">
            While mass-produced jewelry can be under $100, many custom moissanite pieces on
            the market run well over $2,500. Our team felt that gap directly—so we dedicated
            ourselves to offering custom pieces around $1,000, primarily crafted in VVS
            Moissanite &amp; 925 Sterling Silver (with 3–5 letters/numbers options as
            needed), so more people can own meaningful, high-grade custom jewelry.
          </p>
          <p className="m-0 font-medium text-[#0B0B0B]">
            This is why we named our studio 365D4U—we devote 365 days every year to custom
            pieces to make every penny worthwhile.
          </p>
        </EditorialSection>
      </div>

      {/* Craftsmanship Pillars */}
      <section aria-label="What You Can Expect" className="my-12">
        <p className="m-0 text-[11px] font-semibold uppercase tracking-[0.12em] text-[#737373]">
          Atelier Standards
        </p>
        <h2 className="mt-1 mb-6 text-[22px] sm:text-[26px] font-semibold tracking-[-0.02em] text-[#0B0B0B]">
          What You Can Expect
        </h2>
        <div className="grid grid-cols-1 md:grid-cols-3 gap-4 sm:gap-5">
          {ABOUT_PILLARS.map((pillar, idx) => {
            const Icon = idx === 0 ? Gem : idx === 1 ? ShieldCheck : Award
            return (
              <div
                key={pillar.title}
                className="rounded-2xl border border-[#E5E5E5] bg-white p-6"
              >
                <span className="inline-flex h-10 w-10 items-center justify-center rounded-full border border-[#E5E5E5] bg-[#F8F9FA]">
                  <Icon aria-hidden="true" className="h-5 w-5 text-[#0B0B0B]" />
                </span>
                <h3 className="mt-4 mb-2 text-[17px] font-semibold text-[#0B0B0B]">
                  {pillar.title}
                </h3>
                <p className="m-0 text-[14px] leading-[1.65] text-[#525252]">
                  {pillar.description}
                </p>
              </div>
            )
          })}
        </div>
      </section>

      {/* Validated R2 Setting Imagery */}
      <section aria-label="Setting Craftsmanship Showcase" className="mt-12">
        <div className="grid grid-cols-2 lg:grid-cols-4 gap-3 sm:gap-4">
          {CRAFTSMANSHIP_SETTING_SHOWCASE.map((item) => {
            const safeSrc = toSafeImageUrl(item.src)
            if (!safeSrc) return null
            return (
              <figure
                key={item.name}
                className="m-0 overflow-hidden rounded-2xl border border-[#E5E5E5] bg-[#F8F9FA]"
              >
                <div className="aspect-square w-full overflow-hidden bg-white p-3 flex items-center justify-center">
                  <SafeMediaImage
                    src={safeSrc}
                    alt={`${item.name} custom jewelry detail`}
                    className="h-full w-full object-contain block"
                    loading="lazy"
                  />
                </div>
                <figcaption className="border-t border-[#EFEFEF] px-3 py-2.5 text-center text-[13px] font-medium text-[#111111]">
                  {item.name}
                </figcaption>
              </figure>
            )
          })}
        </div>
      </section>
    </EditorialPageShell>
  )
}
