import * as Dialog from '@radix-ui/react-dialog'
import { Expand, Play, X } from 'lucide-react'
import type { StudioMedia, StudioOrderDetail } from '@d4u/contracts/studio-order'

const labels = {
  sketch: '2D Design', cad: '3D Design', wax: 'Wax Mold', casting: 'Silver Mold & Casting',
  polish: 'Polishing', finished: 'Finished piece', additional: 'More photos and videos',
}

// Both account and read-only preview load the approved media URL directly.
export function StudioMediaPreview({
  item,
  label,
  triggerClassName,
  videoLabel = 'Video',
}: {
  item: StudioMedia
  label: string
  triggerClassName?: string
  videoLabel?: string
}) {
  return (
    <Dialog.Root>
      <Dialog.Trigger
        type="button"
        aria-label={'Open ' + label}
        className={
          triggerClassName ??
          'group relative block h-24 w-24 shrink-0 cursor-zoom-in overflow-hidden rounded-lg border border-[#E5E2DC] bg-[#F5F4F1] text-[#0B0B0B] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#0B0B0B] sm:h-28 sm:w-28'
        }
      >
        {item.type === 'video' ? (
          <span className="absolute inset-0 flex flex-col items-center justify-center gap-1.5 bg-[#0B0B0B] text-xs font-medium text-white">
            <span className="flex h-10 w-10 items-center justify-center rounded-full bg-white/15 text-white">
              <Play size={18} aria-hidden />
            </span>
            <span>{videoLabel}</span>
          </span>
        ) : (
          <>
            <span className="absolute inset-0 flex items-center justify-center p-1.5">
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img
                decoding="async"
                src={item.url}
                alt=""
                loading="lazy"
                referrerPolicy="no-referrer"
                className="h-full w-full max-h-full max-w-full object-contain transition-transform duration-200 group-hover:scale-[1.02]"
              />
            </span>
            <span className="pointer-events-none absolute bottom-1.5 right-1.5 rounded-full bg-[#0B0B0B] p-1 text-white">
              <Expand size={11} aria-hidden />
            </span>
          </>
        )}
      </Dialog.Trigger>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-[300] bg-black/90" />
        <Dialog.Content aria-describedby={undefined}
          className="fixed left-1/2 top-1/2 z-[301] flex max-h-[95dvh] w-[94vw] max-w-5xl -translate-x-1/2 -translate-y-1/2 flex-col gap-3 text-white outline-none">
          <div className="flex items-center justify-between gap-3">
            <Dialog.Title className="text-sm font-medium">{label}</Dialog.Title>
            <Dialog.Close aria-label="Close preview" className="rounded-full bg-white/15 p-3 hover:bg-white/25">
              <X size={20} aria-hidden />
            </Dialog.Close>
          </div>
          {item.type === 'video' ? (
            <video className="max-h-[80dvh] w-full object-contain" src={item.url} controls playsInline preload="none" />
          ) : (
            <img loading="lazy" decoding="async" className="max-h-[80dvh] w-full object-contain" src={item.url} alt={label} referrerPolicy="no-referrer" />
          )}
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  )
}

export function StudioGalleries({ galleries }: Pick<StudioOrderDetail, 'galleries'>) {
  if (!galleries.length) return null
  return (
    <section className="space-y-5 rounded-2xl border border-[#E5E5E5] p-5 sm:p-6">
      <h2 className="text-lg font-semibold">Studio photos &amp; videos</h2>
      {galleries.map(({kind, media}) => (
        <div key={kind}>
          <h3 className="mb-2 text-sm font-medium">{labels[kind]}</h3>
          <div className="flex flex-wrap gap-3">
            {media.map((item, index) => (
              <StudioMediaPreview key={item.url} item={item} label={labels[kind] + ' · ' + (index + 1)} />
            ))}
          </div>
        </div>
      ))}
    </section>
  )
}
