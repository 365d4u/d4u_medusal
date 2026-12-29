'use client'

import { TrackedContactLink } from '@/components/tracking/TrackedContactLink'
import { recordContactLinkBehavior } from '@/lib/tracking'
import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { usePathname } from 'next/navigation'
import { Play, VolumeX, X } from 'lucide-react'
import { useStorefrontDockState } from '@/components/storefront/FloatingContactWidget'
import { isContactChannelsExcludedRoute } from '@/lib/contact-channels-routes'
import { shouldHideStatementVideoOnMobile } from '@/lib/mobile-tabbar'
import type { LivestreamLink } from '@/lib/storefront-api'

const useIsomorphicLayoutEffect =
  typeof window !== 'undefined' ? useLayoutEffect : useEffect

const baseUrl = 'https://img.3654u.top/c365/r2/15372874-a0d6-4826-bc2d-ff39c01660d6/2026/12/official-account-update'
const previewUrl = baseUrl + '-mini.mp4'
const fullUrl = baseUrl + '-web-e8d5857f.mp4'
const storageKey = 'statement-video:minimized:' + previewUrl

function useLivestreamLink(disabled: boolean) {
  const [link, setLink] = useState<LivestreamLink | null>()

  useEffect(() => {
    if (disabled) {
      setLink(undefined)
      return
    }
    let pending: AbortController | undefined
    async function refresh() {
      if (document.hidden) return
      pending?.abort()
      const controller = new AbortController()
      pending = controller
      const { signal } = controller
      const timeout = window.setTimeout(() => controller.abort(), 5000)
      try {
        const response = await fetch('/shop/api/livestream', {
          credentials: 'omit', referrerPolicy: 'no-referrer', cache: 'no-store', signal,
        })
        const data = response.ok ? await response.json() : null
        if (controller === pending) setLink(data?.link ?? null)
      } catch {
        if (controller === pending) setLink(null)
      } finally {
        window.clearTimeout(timeout)
      }
    }
    void refresh()
    const timer = window.setInterval(refresh, 45_000)
    document.addEventListener('visibilitychange', refresh)
    return () => {
      pending?.abort()
      pending = undefined
      window.clearInterval(timer)
      document.removeEventListener('visibilitychange', refresh)
    }
  }, [disabled])

  return link
}

export function StatementVideo() {
  const pathname = usePathname()
  const { reportOfficialVideoLayout } = useStorefrontDockState()
  const [isMobileViewport, setIsMobileViewport] = useState<boolean | null>(null)
  const [browserPath, setBrowserPath] = useState<string | null>(null)

  useEffect(() => {
    if (typeof window === 'undefined') return
    const syncPath = () => setBrowserPath(window.location.pathname)
    syncPath()
    window.addEventListener('popstate', syncPath)

    const mql =
      typeof window.matchMedia === 'function'
        ? window.matchMedia('(max-width: 767px)')
        : null
    const syncViewport = () => setIsMobileViewport(mql ? mql.matches : false)
    syncViewport()
    mql?.addEventListener('change', syncViewport)

    return () => {
      window.removeEventListener('popstate', syncPath)
      mql?.removeEventListener('change', syncViewport)
    }
  }, [pathname])

  const effectiveBrowserPath = browserPath ?? pathname
  const hiddenOnMobileAccount =
    isMobileViewport === true &&
    shouldHideStatementVideoOnMobile(pathname, effectiveBrowserPath)
  const excluded =
    isMobileViewport === null ||
    hiddenOnMobileAccount ||
    isContactChannelsExcludedRoute(pathname) ||
    isContactChannelsExcludedRoute(effectiveBrowserPath)
  const link = useLivestreamLink(excluded)

  useEffect(() => {
    if (excluded || link === undefined) {
      reportOfficialVideoLayout({ state: 'hidden', width: 0, height: 0 })
    }
  }, [excluded, link, reportOfficialVideoLayout])

  // Wait for the initial setting so live visitors never see the recorded-video action first.
  if (excluded || link === undefined) return null
  return <FloatingVideo link={link} />
}

function FloatingVideo({ link }: { link: LivestreamLink | null }) {
  const pathname = usePathname()
  const brandNotice = pathname === '/custom365d'
  const studioDetail = pathname.startsWith('/account/custom-orders/studio/')
  const asideRef = useRef<HTMLElement>(null)
  const watchButton = useRef<HTMLButtonElement>(null)
  const liveLink = useRef<HTMLAnchorElement>(null)
  const restoreButton = useRef<HTMLButtonElement>(null)
  const preview = useRef<HTMLVideoElement>(null)
  const player = useRef<HTMLVideoElement>(null)
  const dialog = useRef<HTMLDialogElement>(null)
  const { orderHelpExpanded, reportOfficialVideoLayout } = useStorefrontDockState()
  const [narrowViewport, setNarrowViewport] = useState(false)
  const [minimized, setMinimized] = useState<boolean | null>(null)
  const [previewPaused, setPreviewPaused] = useState(false)
  const [failed, setFailed] = useState(false)

  useEffect(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') {
      return
    }
    const mql = window.matchMedia('(max-width: 767px)')
    const syncViewport = () => setNarrowViewport(mql.matches)
    syncViewport()
    mql.addEventListener('change', syncViewport)
    return () => mql.removeEventListener('change', syncViewport)
  }, [])

  const effectiveMinimized =
    minimized === null ? null : minimized || (narrowViewport && orderHelpExpanded)

  useEffect(() => {
    // Keep the brand notice and mobile timeline readable without changing the saved preference.
    const compact = brandNotice || (studioDetail && window.matchMedia('(max-width: 767px)').matches)
    try {
      setMinimized(compact || sessionStorage.getItem(storageKey) === '1')
    } catch {
      setMinimized(compact)
    }
  }, [brandNotice, studioDetail])

  function minimize(value: boolean) {
    setMinimized(value)
    requestAnimationFrame(() => {
      const next = value ? restoreButton.current : liveLink.current ?? watchButton.current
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
  }, [pathname, link?.url])

  useEffect(() => {
    const clip = preview.current
    const modal = dialog.current
    if (!clip || !modal) return
    let visible = typeof IntersectionObserver === 'undefined'
    const syncPlayback = () => {
      if (!visible || document.hidden || modal.open) {
        clip.pause()
        return
      }
      if (!clip.hasAttribute('src')) clip.src = previewUrl
      void clip.play().catch(() => setPreviewPaused(true))
    }
    const observer = visible ? null : new IntersectionObserver(([entry]) => {
      visible = entry.isIntersecting
      syncPlayback()
    })
    if (observer) observer.observe(clip)
    else syncPlayback()
    document.addEventListener('visibilitychange', syncPlayback)
    modal.addEventListener('close', syncPlayback)
    return () => {
      observer?.disconnect()
      document.removeEventListener('visibilitychange', syncPlayback)
      modal.removeEventListener('close', syncPlayback)
      clip.pause()
    }
  }, [effectiveMinimized])

  function watch(event?: React.MouseEvent<HTMLButtonElement>) {
    recordContactLinkBehavior?.({
      href: fullUrl,
      targetHint: 'video',
      placement: 'statement_video',
      domEvent: event,
    })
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

  useIsomorphicLayoutEffect(() => {
    if (effectiveMinimized === null) {
      reportOfficialVideoLayout({ state: 'hidden', width: 0, height: 0 })
      return
    }
    const el = asideRef.current
    if (!el) {
      reportOfficialVideoLayout({
        state: effectiveMinimized ? 'minimized' : 'expanded',
        width: effectiveMinimized ? 136 : narrowViewport ? 90 : 124,
        height: effectiveMinimized ? 44 : narrowViewport ? 160 : 220,
      })
      return
    }

    const syncMetrics = () => {
      const rect = el.getBoundingClientRect()
      const measuredWidth = Math.ceil(rect.width)
      const measuredHeight = Math.ceil(rect.height)
      reportOfficialVideoLayout({
        state: effectiveMinimized ? 'minimized' : 'expanded',
        width:
          measuredWidth > 0
            ? measuredWidth
            : effectiveMinimized
              ? 136
              : narrowViewport
                ? 90
                : 124,
        height:
          measuredHeight > 0
            ? measuredHeight
            : effectiveMinimized
              ? 44
              : narrowViewport
                ? 160
                : 220,
      })
    }

    syncMetrics()
    const observer =
      typeof ResizeObserver !== 'undefined'
        ? new ResizeObserver(syncMetrics)
        : null
    observer?.observe(el)
    window.addEventListener('resize', syncMetrics, { passive: true })

    return () => {
      observer?.disconnect()
      window.removeEventListener('resize', syncMetrics)
    }
  }, [effectiveMinimized, link?.label, link?.url, narrowViewport, reportOfficialVideoLayout])

  useEffect(() => {
    return () => {
      reportOfficialVideoLayout({ state: 'hidden', width: 0, height: 0 })
    }
  }, [reportOfficialVideoLayout])

  if (effectiveMinimized === null) return null

  return (
    <aside
      ref={asideRef}
      data-statement-video="true"
      data-statement-video-state={effectiveMinimized ? 'minimized' : 'expanded'}
      aria-label={link?.label ?? 'Official update'}
      className="pointer-events-auto flex shrink-0 flex-col items-center text-[11px] md:text-[13px] font-semibold text-white"
    >
      {effectiveMinimized && link ? (
        <div className="flex min-h-11 max-w-[108px] items-stretch overflow-hidden rounded-full bg-[#171717] shadow-lg md:max-w-[200px]">
          <button
            type="button"
            ref={restoreButton}
            aria-label="Expand video"
            onClick={() => minimize(false)}
            className="grid w-8 shrink-0 place-items-center pl-1 hover:bg-white/10 focus-visible:outline-offset-[-3px] md:w-10"
          >
            <Play size={14} aria-hidden />
          </button>
          <TrackedContactLink placement="livestream_widget"
            targetType="live_stream"
            href={link.url}
            target="_blank"
            rel="noopener noreferrer"
            className="flex min-w-0 flex-1 items-center justify-center py-2 pr-3 text-center leading-tight [overflow-wrap:anywhere] hover:underline focus-visible:outline-offset-[-3px]"
          >
            <span>{link.label}</span>
          </TrackedContactLink>
        </div>
      ) : effectiveMinimized ? (
        <button
          type="button"
          ref={restoreButton}
          onClick={() => minimize(false)}
          aria-label="Restore official update"
          className="inline-flex min-h-11 items-center gap-1 rounded-full bg-[#171717] px-2 shadow-lg md:px-3"
        >
          <Play size={13} aria-hidden />
          <span>Official update</span>
        </button>
      ) : (
        <div className="relative aspect-[9/16] w-[90px] md:w-[124px] max-h-[45dvh] overflow-hidden rounded-xl bg-[#191919] shadow-lg ring-1 ring-white">
          <video
            ref={preview}
            muted playsInline loop preload="none"
            aria-hidden="true"
            onPlaying={() => setPreviewPaused(false)}
            className="h-full w-full object-contain"
          />
          {link ? (
            <TrackedContactLink placement="livestream_widget"
              targetType="live_stream"
              ref={liveLink}
              href={link.url}
              target="_blank"
              rel="noopener noreferrer"
              className="absolute inset-0 flex items-end bg-gradient-to-t from-black/90 via-transparent text-center focus-visible:outline-offset-[-3px]"
            >
              <span className="w-full px-1.5 pb-2 leading-tight [overflow-wrap:anywhere]">
                <span aria-hidden="true" className="mr-1 inline-block size-1.5 rounded-full bg-red-500 align-middle motion-safe:animate-pulse" />
                <span>{link.label}</span>
              </span>
            </TrackedContactLink>
          ) : (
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
              <span>Official update</span>
            </button>
          )}
          <button
            type="button"
            aria-label={link ? 'Minimize video' : 'Minimize official update'}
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
        {failed && (
          <a
            href={fullUrl}
            onClick={(event) => {
              recordContactLinkBehavior?.({
                href: fullUrl,
                targetHint: 'video',
                placement: 'statement_video',
                domEvent: event,
              })
            }}
            className="absolute inset-x-0 top-1/2 bg-black p-3 text-center underline"
          >
            Open video
          </a>
        )}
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
