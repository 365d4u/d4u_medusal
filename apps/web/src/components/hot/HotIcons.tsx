import type { SVGProps } from 'react'

type IconProps = SVGProps<SVGSVGElement>

export function HotHeartIcon({
  filled = false,
  className = '',
  ...props
}: IconProps & { filled?: boolean }) {
  return (
    <svg
      viewBox="0 0 24 24"
      aria-hidden="true"
      className={`hc-use-heart${filled ? ' hc-heart-filled' : ''}${className ? ` ${className}` : ''}`}
      {...props}
    >
      <path d="M20.8 4.95a5.65 5.65 0 0 0-8 0l-.8.82-.8-.82a5.66 5.66 0 0 0-8 8L12 21.5l8.8-8.55a5.65 5.65 0 0 0 0-8Z" />
    </svg>
  )
}

export function HotOutIcon(props: IconProps) {
  return (
    <svg viewBox="0 0 24 24" aria-hidden="true" {...props}>
      <path d="M5.5 18.5 18.5 5.5m-11 0h11v11" />
    </svg>
  )
}

export function HotChevronRightIcon(props: IconProps) {
  return (
    <svg viewBox="0 0 24 24" aria-hidden="true" {...props}>
      <path d="m9 5 7 7-7 7" />
    </svg>
  )
}

export function HotChevronLeftIcon(props: IconProps) {
  return (
    <svg viewBox="0 0 24 24" aria-hidden="true" {...props}>
      <path d="m15 5-7 7 7 7" />
    </svg>
  )
}

export function HotCloseIcon(props: IconProps) {
  return (
    <svg viewBox="0 0 24 24" aria-hidden="true" {...props}>
      <path d="m5 5 14 14M19 5 5 19" />
    </svg>
  )
}

export function HotTuneIcon(props: IconProps) {
  return (
    <svg viewBox="0 0 24 24" aria-hidden="true" {...props}>
      <path d="M2 7h4m5 0h11M2 17h11m5 0h4" />
      <circle cx="8.5" cy="7" r="2.55" />
      <circle cx="15.5" cy="17" r="2.55" />
    </svg>
  )
}

export function HotPlayIcon(props: IconProps) {
  return (
    <svg viewBox="0 0 24 24" aria-hidden="true" {...props}>
      <path
        fill="currentColor"
        strokeWidth="1.5"
        d="M6 4.3Q6 2.9 7.3 3.7l13 7.55q1.2.75 0 1.5l-13 7.55Q6 21.1 6 19.7Z"
      />
    </svg>
  )
}

export function HotPauseIcon(props: IconProps) {
  return (
    <svg viewBox="0 0 24 24" aria-hidden="true" {...props}>
      <path strokeWidth="3.6" d="M7.7 5v14m8.6-14v14" />
    </svg>
  )
}

export function HotVolumeOnIcon(props: IconProps) {
  return (
    <svg viewBox="0 0 24 24" aria-hidden="true" {...props}>
      <path d="M11 5 6 9H2v6h4l5 4V5Z" />
      <path d="M15.54 8.46a5 5 0 0 1 0 7.07" />
      <path d="M19.07 4.93a10 10 0 0 1 0 14.14" />
    </svg>
  )
}

export function HotVolumeMutedIcon(props: IconProps) {
  return (
    <svg viewBox="0 0 24 24" aria-hidden="true" {...props}>
      <path d="M11 5 6 9H2v6h4l5 4V5Z" />
      <path d="m22 9-6 6" />
      <path d="m16 9 6 6" />
    </svg>
  )
}
