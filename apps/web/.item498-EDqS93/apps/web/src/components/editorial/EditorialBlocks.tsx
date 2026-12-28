import { DeferredVideo } from '@/components/storefront/DeferredVideo'
import type { ReactNode } from 'react'
import { AlertTriangle, Info, Sparkles } from 'lucide-react'
import { SafeMediaImage } from '@/components/storefront/SafeMediaImage'
import { toSafeImageUrl, toSafeVideoUrl } from '@/lib/media-url'

export interface EditorialSectionProps {
  id?: string
  eyebrow?: string
  title: string
  children: ReactNode
}

export function EditorialSection({
  id,
  eyebrow,
  title,
  children,
}: EditorialSectionProps) {
  return (
    <section
      id={id}
      className="scroll-mt-[calc(var(--d4u-header-height,158px)+20px)] border-b border-[#EFEFEF] pb-8 mb-8 last:border-b-0 last:pb-0 last:mb-0"
    >
      {eyebrow ? (
        <p className="m-0 mb-1.5 text-[11px] font-semibold uppercase tracking-[0.12em] text-[#737373]">
          {eyebrow}
        </p>
      ) : null}
      <h2 className="m-0 mb-4 text-[21px] sm:text-[24px] font-semibold tracking-[-0.02em] leading-[1.25] text-[#0B0B0B]">
        {title}
      </h2>
      <div className="space-y-3.5 text-[15px] leading-[1.72] text-[#333333]">
        {children}
      </div>
    </section>
  )
}

export interface EditorialCalloutProps {
  tone?: 'neutral' | 'warning' | 'gold'
  title: string
  children: ReactNode
}

export function EditorialCallout({
  tone = 'neutral',
  title,
  children,
}: EditorialCalloutProps) {
  const styles =
    tone === 'warning'
      ? 'border-[#F5D0A9] bg-[#FFFBEB] text-[#7C2D12]'
      : tone === 'gold'
        ? 'border-[#E6D9BE] bg-[#FAF7F0] text-[#3F331E]'
        : 'border-[#E5E5E5] bg-[#F8F9FA] text-[#262626]'

  const Icon =
    tone === 'warning' ? AlertTriangle : tone === 'gold' ? Sparkles : Info

  return (
    <div className={`rounded-xl border px-4 py-4 sm:px-5 sm:py-4 ${styles}`}>
      <div className="flex items-start gap-3">
        <Icon aria-hidden="true" className="h-4 w-4 shrink-0 mt-1 opacity-85" />
        <div className="min-w-0 flex-1">
          <div className="text-[14px] font-semibold tracking-[-0.01em] text-[#0B0B0B]">
            {title}
          </div>
          <div className="mt-1.5 text-[14px] leading-[1.65] space-y-1.5">
            {children}
          </div>
        </div>
      </div>
    </div>
  )
}

export interface EditorialFigureProps {
  src: string
  alt: string
  caption?: string
  aspectClass?: string
}

export function EditorialFigure({
  src,
  alt,
  caption,
  aspectClass = 'aspect-[4/3]',
}: EditorialFigureProps) {
  const safeSrc = toSafeImageUrl(src)
  if (!safeSrc) return null

  return (
    <figure className="my-6 overflow-hidden rounded-2xl border border-[#E5E5E5] bg-[#F8F9FA]">
      <div className={`w-full overflow-hidden bg-[#F5F5F5] ${aspectClass}`}>
        <SafeMediaImage
          src={safeSrc}
          alt={alt}
          className="h-full w-full object-cover block"
          loading="lazy"
        />
      </div>
      {caption ? (
        <figcaption className="border-t border-[#EFEFEF] px-4 py-3 text-[13px] leading-[1.5] text-[#595959]">
          {caption}
        </figcaption>
      ) : null}
    </figure>
  )
}

export interface EditorialVideoFigureProps {
  src: string
  caption?: string
}

export function EditorialVideoFigure({
  src,
  caption,
}: EditorialVideoFigureProps) {
  const safeSrc = toSafeVideoUrl(src)
  if (!safeSrc) return null

  return (
    <figure className="my-6 overflow-hidden rounded-2xl border border-[#E5E5E5] bg-[#0B0B0B]">
      <DeferredVideo
        controls
        playsInline
        src={safeSrc}
        width={540}
        height={960}
        className="w-full max-h-[520px] block bg-black"
      />
      {caption ? (
        <figcaption className="border-t border-white/10 bg-[#141418] px-4 py-3 text-[13px] leading-[1.5] text-[#CBD5E1]">
          {caption}
        </figcaption>
      ) : null}
    </figure>
  )
}
