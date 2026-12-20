'use client'

import { useEffect, useRef, useState } from 'react'
import { usePathname } from 'next/navigation'
import { Play, VolumeX, X } from 'lucide-react'

const baseUrl = 'https://img.3654u.top/c365/r2/15372874-a0d6-4826-bc2d-ff39c01660d6/2026/12/official-account-update'
const previewUrl = baseUrl + '-mini.mp4'
const fullUrl = baseUrl + '-web-e8d5857f.mp4'
const storageKey = 'statement-video:minimized:' + previewUrl

export function StatementVideo() {
  const pathname = usePathname()
  const watchButton = useRef<HTMLButtonElement>(null)
  const restoreButton = useRef<HTMLButtonElement>(null)
  const preview = useRef<HTMLVideoElement>(null)
  const player = useRef<HTMLVideoElement>(null)
  const dialog = useRef<HTMLDialogElement>(null)
  const [minimized, setMinimized] = useState<boolean | null>(null)
  const [previewPaused, setPreviewPaused] = useState(false)
  const [failed, setFailed] = useState(false)

  useEffect(() => {
    try {
      setMinimized(sessionStorage.getItem(storageKey) === '1')
    } catch {
      setMinimized(false)
    }
  }, [])

  function minimize(value: boolean) {
    setMinimized(value)
    requestAnimationFrame(() => {
      const next = value ? restoreButton.current : watchButton.current
      next?.focus({ preventScroll: true })
    })
    try {
      if (value) sessionStorage.setItem(storageKey, '1')
      else sessionStorage.removeItem(storageKey)
    } catch {
      // In private browsing the in-memory state still works.
    }
  }

  useEffect(() => {
    dialog.current?.close()
  }, [pathname])

  useEffect(() => {
    const clip = preview.current
    const modal = dialog.current
    if (!clip || !modal) return
    const syncPlayback = () => {
      if (document.hidden || modal.open) clip.pause()
      else void clip.play().catch(() => setPreviewPaused(true))
    }
    syncPlayback()
    document.addEventListener('visibilitychange', syncPlayback)
    modal.addEventListener('close', syncPlayback)
    return () => {
      document.removeEventListener('visibilitychange', syncPlayback)
      modal.removeEventListener('close', syncPlayback)
      clip.pause()
    }
  }, [minimized])

  function watch() {
    const video = player.current
    if (!dialog.current || !video) return
    preview.current?.pause()
    setFailed(false)
    dialog.current.showModal()
    video.src = fullUrl
    void video.play().catch(() => {
      // Native controls remain available when autoplay is blocked.
      if (video.error) setFailed(true)
    })
  }

  function stop() {
    const video = player.current
    if (!video) return
    video.pause()
    video.removeAttribute('src')
    video.load()
  }

  if (minimized === null) return null

  return (
    <aside aria-label="Official update" className="pointer-events-auto shrink-0 text-[11px] md:text-[13px] font-semibold text-white">
      {minimized ? (
        <button
          type="button"
          ref={restoreButton}
          onClick={() => minimize(false)}
          aria-label="Restore official update"
          className="inline-flex min-h-11 items-center gap-1 rounded-full bg-[#171717] px-2 shadow-lg md:px-3"
        >
          <Play size={13} aria-hidden /> Official update
        </button>
      ) : (
        <div className="relative aspect-[9/16] w-[90px] md:w-[124px] max-h-[45dvh] overflow-hidden rounded-xl bg-[#191919] shadow-lg ring-1 ring-white">
          <video
            ref={preview}
            src={previewUrl}
            muted playsInline loop preload="none"
            aria-hidden="true"
            onPlaying={() => setPreviewPaused(false)}
            className="h-full w-full object-contain"
          />
          <button
            type="button"
            ref={watchButton}
            aria-label="Watch official update with sound"
            aria-haspopup="dialog"
            onClick={watch}
            className="absolute inset-0 flex flex-col items-center justify-end bg-gradient-to-t from-black/80 via-transparent pb-2"
          >
            <VolumeX className="absolute left-1.5 top-2 rounded-full bg-black/70 p-1" size={23} />
            {previewPaused && <Play className="absolute top-1/2 -translate-y-1/2 rounded-full bg-black/70 p-1" size={30} />}
            Official update
          </button>
          <button
            type="button"
            aria-label="Minimize official update"
            className="absolute -right-1 -top-1 grid size-11 place-items-center"
            onClick={() => minimize(true)}
          >
            <X className="rounded-full bg-black/70 p-1" size={24} />
          </button>
        </div>
      )}
      <dialog
        ref={dialog}
        aria-label="Official update"
        className="fixed inset-0 m-auto aspect-[9/16] w-[min(92vw,48dvh,460px)] overflow-hidden rounded-[14px] border-0 bg-[#111] p-0 text-white backdrop:bg-black/80"
        onClick={event => { if (event.target === event.currentTarget) dialog.current?.close() }}
        onClose={stop}
      >
        <video
          ref={player}
          controls playsInline preload="none"
          aria-label="Official update"
          onError={() => { if (dialog.current?.open) setFailed(true) }}
          className="h-full w-full object-contain"
        />
        {failed && <a href={fullUrl} className="absolute inset-x-0 top-1/2 bg-black p-3 text-center underline">Open video</a>}
        <button
          type="button"
          aria-label="Close official update"
          className="absolute right-1 top-1 grid size-11 place-items-center"
          onClick={() => dialog.current?.close()}
        >
          <X className="rounded-full bg-black/70 p-1.5" size={34} />
        </button>
      </dialog>
    </aside>
  )
}
