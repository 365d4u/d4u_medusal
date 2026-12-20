'use client'

import { Play, VolumeX, X } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import type { HomepageStatementVideo } from '@/lib/storefront-api'
import styles from './StatementVideo.module.css'

export function StatementVideo({ previewUrl, videoUrl }: HomepageStatementVideo) {
  const preferenceKey = `statement-video:minimized:${previewUrl}`
  const [minimized, setMinimized] = useState<boolean | null>(null)
  const [previewPlaying, setPreviewPlaying] = useState(false)
  const [playbackFailed, setPlaybackFailed] = useState(false)
  const previewRef = useRef<HTMLVideoElement>(null)
  const fullVideoRef = useRef<HTMLVideoElement>(null)
  const dialogRef = useRef<HTMLDialogElement>(null)
  const openRef = useRef<HTMLButtonElement>(null)
  const restoreRef = useRef<HTMLButtonElement>(null)

  useEffect(() => {
    try {
      setMinimized(sessionStorage.getItem(preferenceKey) === '1')
    } catch {
      setMinimized(false)
    }
  }, [preferenceKey])

  useEffect(() => {
    const preview = previewRef.current
    if (!preview) return

    function updatePlayback() {
      if (document.hidden || dialogRef.current?.open) {
        preview?.pause()
        if (document.hidden) fullVideoRef.current?.pause()
      } else {
        void preview?.play().catch(() => setPreviewPlaying(false))
      }
    }

    updatePlayback()
    document.addEventListener('visibilitychange', updatePlayback)
    return () => document.removeEventListener('visibilitychange', updatePlayback)
  }, [minimized, previewUrl])

  function toggleMinimized(value: boolean) {
    try {
      if (value) sessionStorage.setItem(preferenceKey, '1')
      else sessionStorage.removeItem(preferenceKey)
    } catch {
      // The control still applies to the current page.
    }
    setMinimized(value)
    requestAnimationFrame(() => {
      const target = value ? restoreRef.current : openRef.current
      target?.focus({ preventScroll: true })
    })
  }

  function openVideo() {
    const dialog = dialogRef.current
    const fullVideo = fullVideoRef.current
    if (!dialog || !fullVideo) return
    if (typeof dialog.showModal !== 'function') {
      window.location.assign(videoUrl)
      return
    }

    setPlaybackFailed(false)
    dialog.showModal()
    previewRef.current?.pause()
    fullVideo.src = videoUrl
    fullVideo.muted = false
    void fullVideo.play().catch(() => {
      if (dialog.open) fullVideo.focus()
    })
  }

  function afterClose() {
    const fullVideo = fullVideoRef.current
    fullVideo?.pause()
    fullVideo?.removeAttribute('src')
    fullVideo?.load()
    if (!document.hidden) void previewRef.current?.play().catch(() => setPreviewPlaying(false))
    openRef.current?.focus({ preventScroll: true })
  }

  if (minimized === null) return null

  return (
    <aside className={styles.widget} aria-label="Official update">
      {minimized ? (
        <button
          ref={restoreRef}
          type="button"
          className={styles.restore}
          onClick={() => toggleMinimized(false)}
        >
          <Play size={14} fill="currentColor" aria-hidden />
          Official update
        </button>
      ) : (
        <div className={styles.card}>
          <video
            ref={previewRef}
            src={previewUrl}
            muted
            loop
            playsInline
            preload="none"
            aria-hidden
            onPlaying={() => setPreviewPlaying(true)}
            onPause={() => setPreviewPlaying(false)}
            onError={() => setPreviewPlaying(false)}
          />
          <button
            ref={openRef}
            type="button"
            className={styles.open}
            aria-haspopup="dialog"
            aria-label="Watch official update with sound"
            onClick={openVideo}
          >
            <VolumeX className={styles.muted} size={14} aria-hidden />
            {!previewPlaying ? <Play className={styles.play} size={22} fill="currentColor" aria-hidden /> : null}
            Official update
          </button>
          <button
            type="button"
            className={styles.minimize}
            aria-label="Minimize official update"
            onClick={() => toggleMinimized(true)}
          >
            <X size={15} aria-hidden />
          </button>
        </div>
      )}

      <dialog
        ref={dialogRef}
        className={styles.dialog}
        aria-label="Official update"
        onClick={(event) => {
          if (event.target === event.currentTarget) event.currentTarget.close()
        }}
        onKeyDown={(event) => {
          if (event.key === 'Escape') event.stopPropagation()
        }}
        onClose={afterClose}
      >
        <video
          ref={fullVideoRef}
          controls
          playsInline
          preload="none"
          aria-label="Official account update"
          onError={() => {
            if (dialogRef.current?.open) setPlaybackFailed(true)
          }}
        />
        <button
          type="button"
          className={styles.close}
          aria-label="Close video"
          onClick={() => dialogRef.current?.close()}
        >
          <X size={22} aria-hidden />
        </button>
        {playbackFailed ? (
          <a className={styles.fallback} href={videoUrl}>Open the original video</a>
        ) : null}
      </dialog>
    </aside>
  )
}
