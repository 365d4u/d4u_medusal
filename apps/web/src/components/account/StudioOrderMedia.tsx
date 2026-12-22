import * as Dialog from '@radix-ui/react-dialog'
import { Expand, Play, X } from 'lucide-react'
import type { StudioMedia, StudioOrderDetail } from '@d4u/contracts/studio-order'

const labels = {
  sketch: 'Design sketches', cad: '3D designs', wax: 'Wax model', casting: 'Casting',
  polish: 'Polishing', finished: 'Finished piece', additional: 'More photos and videos',
}

// Flow serves private order media from a different host than the public catalog.
export function StudioMediaPreview({ item, label }: { item: StudioMedia; label: string }) {
  return (
    <Dialog.Root>
      <Dialog.Trigger type="button" aria-label={'Open ' + label}
        className="relative h-20 w-20 shrink-0 cursor-zoom-in overflow-hidden rounded-lg bg-[#171717] text-white focus-visible:outline-2 focus-visible:outline-offset-2 sm:h-24 sm:w-24">
        {item.type === 'video' ? (
          <span className="flex flex-col items-center gap-1 text-xs"><Play size={20} aria-hidden />Video</span>
        ) : (
          <>
            <img decoding="async" src={item.url} alt="" loading="lazy" referrerPolicy="no-referrer" className="h-full w-full object-cover" />
            <span className="absolute bottom-1 right-1 rounded-full bg-black/60 p-1"><Expand size={12} aria-hidden /></span>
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
            <video className="max-h-[80dvh] w-full" src={item.url} controls playsInline preload="none" />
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
