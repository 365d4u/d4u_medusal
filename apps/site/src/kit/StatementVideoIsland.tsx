import { useEffect, useRef, useState } from 'react'
import { Play, VolumeX, X } from 'lucide-react'
import { canQuerySameOriginStorefrontApi } from './contact-channels'

interface LivestreamLink {
  label: string
  url: string
}

const BASE_URL =
  'https://img.3654u.top/c365/r2/15372874-a0d6-4826-bc2d-ff39c01660d6/2026/12/official-account-update'
const PREVIEW_URL = `${BASE_URL}-mini.mp4`
const FULL_URL = `${BASE_URL}-web-e8d5857f.mp4`
const STORAGE_KEY = `statement-video:minimized:${PREVIEW_URL}`

export default function StatementVideoIsland() {
  const [link, setLink] = useState<LivestreamLink | null | undefined>(undefined)
  const [minimized, setMinimized] = useState<boolean>(true)
  const [previewPaused, setPreviewPaused] = useState(false)
  const [failed, setFailed] = useState(false)
  const previewRef = useRef<HTMLVideoElement | null>(null)
  const playerRef = useRef<HTMLVideoElement | null>(null)
  const dialogRef = useRef<HTMLDialogElement | null>(null)

  useEffect(() => {
    try {
      setMinimized(sessionStorage.getItem(STORAGE_KEY) === '1')
    } catch {
      setMinimized(false)
    }

    if (!canQuerySameOriginStorefrontApi()) {
      // Keep preview environments zero-network-noise; stay hidden cleanly when offline
      setLink(undefined)
      return
    }

    let cancelled = false
    const controller = typeof AbortController !== 'undefined' ? new AbortController() : null
    const timeoutId = window.setTimeout(() => controller?.abort(), 4500)

    void fetch('/shop/api/livestream', {
      credentials: 'omit',
      referrerPolicy: 'no-referrer',
      cache: 'no-store',
      signal: controller?.signal,
    })
      .then(async (res) => (res.ok ? ((await res.json().catch(() => null)) as { link?: LivestreamLink | null } | null) : null))
      .then((data) => {
        if (!cancelled) setLink(data?.link ?? null)
      })
      .catch(() => {
        if (!cancelled) setLink(null)
      })
      .finally(() => {
        window.clearTimeout(timeoutId)
      })

    return () => {
      cancelled = true
      controller?.abort()
      window.clearTimeout(timeoutId)
    }
  }, [])

  useEffect(() => {
    const clip = previewRef.current
    const modal = dialogRef.current
    if (!clip || !modal || minimized) return
    const syncPlayback = () => {
      if (document.hidden || modal.open) {
        clip.pause()
        return
      }
      if (!clip.hasAttribute('src')) clip.src = PREVIEW_URL
      void clip.play().catch(() => setPreviewPaused(true))
    }
    syncPlayback()
    document.addEventListener('visibilitychange', syncPlayback)
    modal.addEventListener('close', syncPlayback)
    return () => {
      document.removeEventListener('visibilitychange', syncPlayback)
      modal.removeEventListener('close', syncPlayback)
      clip.pause()
    }
  }, [minimized, link])

  if (link === undefined) return null

  const toggleMinimize = (value: boolean) => {
    setMinimized(value)
    try {
      if (value) sessionStorage.setItem(STORAGE_KEY, '1')
      else sessionStorage.removeItem(STORAGE_KEY)
    } catch {
      // Non-fatal
    }
  }

  const openModal = () => {
    const video = playerRef.current
    if (!dialogRef.current || !video) return
    previewRef.current?.pause()
    setFailed(false)
    dialogRef.current.showModal()
    video.src = FULL_URL
    void video.play().catch(() => {
      if (video.error) setFailed(true)
    })
  }

  const stopModal = () => {
    const video = playerRef.current
    if (!video) return
    video.pause()
    video.removeAttribute('src')
    video.load()
  }

  return (
    <aside
      data-statement-video="true"
      data-statement-video-state={minimized ? 'minimized' : 'expanded'}
      aria-label={link?.label ?? 'Official update'}
      className="hidden md:flex fixed left-6 bottom-20 z-[35] flex-col items-center text-[13px] font-semibold text-white"
    >
      {minimized && link ? (
        <div className="flex min-h-11 max-w-[200px] items-stretch overflow-hidden rounded-full bg-[#171717] shadow-lg">
          <button
            type="button"
            aria-label="Expand video"
            onClick={() => toggleMinimize(false)}
            className="grid w-10 shrink-0 place-items-center pl-1 hover:bg-white/10 cursor-pointer"
          >
            <Play size={14} aria-hidden="true" />
          </button>
          <a
            href={link.url}
            target="_blank"
            rel="noopener noreferrer"
            data-d4u-event="contact"
            data-d4u-placement="livestream_widget"
            className="flex min-w-0 flex-1 items-center justify-center py-2 pr-3 text-center leading-tight text-white no-underline hover:underline"
          >
            <span>{link.label}</span>
          </a>
        </div>
      ) : minimized ? (
        <button
          type="button"
          onClick={() => toggleMinimize(false)}
          aria-label="Restore official update"
          className="inline-flex min-h-11 items-center gap-1.5 rounded-full bg-[#171717] px-3 text-white shadow-lg cursor-pointer"
        >
          <Play size={13} aria-hidden="true" />
          <span>Official update</span>
        </button>
      ) : (
        <div className="relative aspect-[9/16] w-[124px] max-h-[45dvh] overflow-hidden rounded-xl bg-[#191919] shadow-lg ring-1 ring-white">
          <video
            ref={previewRef}
            muted
            playsInline
            loop
            preload="none"
            aria-hidden="true"
            onPlaying={() => setPreviewPaused(false)}
            className="h-full w-full object-contain"
          />
          {link ? (
            <a
              href={link.url}
              target="_blank"
              rel="noopener noreferrer"
              className="absolute inset-0 flex items-end bg-gradient-to-t from-black/90 via-transparent text-center text-white no-underline"
            >
              <span className="w-full px-1.5 pb-2 leading-tight">
                <span aria-hidden="true" className="mr-1 inline-block size-1.5 rounded-full bg-red-500 align-middle" />
                <span>{link.label}</span>
              </span>
            </a>
          ) : (
            <button
              type="button"
              aria-label="Watch official update with sound"
              aria-haspopup="dialog"
              onClick={openModal}
              className="absolute inset-0 flex flex-col items-center justify-end bg-gradient-to-t from-black/80 via-transparent pb-2 text-white cursor-pointer"
            >
              <VolumeX className="absolute left-1.5 top-2 rounded-full bg-black/70 p-1" size={23} />
              {previewPaused ? (
                <Play className="absolute top-1/2 -translate-y-1/2 rounded-full bg-black/70 p-1" size={30} />
              ) : null}
              <span>Official update</span>
            </button>
          )}
          <button
            type="button"
            aria-label="Minimize official update"
            onClick={() => toggleMinimize(true)}
            className="absolute -right-1 -top-1 grid size-11 place-items-center cursor-pointer"
          >
            <X className="rounded-full bg-black/70 p-1 text-white" size={24} />
          </button>
        </div>
      )}

      <dialog
        ref={dialogRef}
        aria-label="Official update"
        className="fixed inset-0 m-auto aspect-[9/16] w-[min(92vw,48dvh,460px)] overflow-hidden rounded-[14px] border-0 bg-[#111] p-0 text-white backdrop:bg-black/80"
        onClick={(event) => {
          if (event.target === event.currentTarget) dialogRef.current?.close()
        }}
        onClose={stopModal}
      >
        <video
          ref={playerRef}
          controls
          playsInline
          preload="none"
          aria-label="Official update"
          onError={() => {
            if (dialogRef.current?.open) setFailed(true)
          }}
          className="h-full w-full object-contain"
        />
        {failed ? (
          <a
            href={FULL_URL}
            target="_blank"
            rel="noopener noreferrer"
            className="absolute inset-x-0 top-1/2 bg-black p-3 text-center text-white underline"
          >
            Open video
          </a>
        ) : null}
        <button
          type="button"
          aria-label="Close official update"
          onClick={() => dialogRef.current?.close()}
          className="absolute right-1 top-1 grid size-11 place-items-center cursor-pointer"
        >
          <X className="rounded-full bg-black/70 p-1.5 text-white" size={34} />
        </button>
      </dialog>
    </aside>
  )
}
