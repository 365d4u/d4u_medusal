import type { SVGProps } from 'react'

export type ChatIconProps = SVGProps<SVGSVGElement> & {
  strokeWidth?: number
}

const BASE_SVG_PROPS = {
  viewBox: '0 0 20 20',
  fill: 'none',
  stroke: 'currentColor',
  strokeLinecap: 'round' as const,
  strokeLinejoin: 'round' as const,
  'aria-hidden': true as const,
}

/**
 * Composer left: minimalist rounded gallery frame + single-stroke ridge + fine sun pinpoint.
 */
export function PhotoIcon({
  className = 'h-[18px] w-[18px]',
  strokeWidth = 1.5,
  ...props
}: ChatIconProps) {
  return (
    <svg {...BASE_SVG_PROPS} strokeWidth={strokeWidth} className={className} {...props}>
      <rect x="2.75" y="3.75" width="14.5" height="12.5" rx="2.75" />
      <path d="M3.25 13.85 7.1 10.1a1.25 1.25 0 0 1 1.75.02l2.1 2.1a1.15 1.15 0 0 0 1.63 0l1.17-1.17a1.15 1.15 0 0 1 1.63 0l1.45 1.45" />
      <circle cx="13.5" cy="7.4" r="1.05" fill="currentColor" stroke="none" />
    </svg>
  )
}

/**
 * Delicate thin rotating ring for photo upload and loading states.
 */
export function SpinnerIcon({
  className = 'h-[18px] w-[18px] animate-spin',
  strokeWidth = 1.5,
  ...props
}: ChatIconProps) {
  return (
    <svg {...BASE_SVG_PROPS} strokeWidth={strokeWidth} className={className} {...props}>
      <circle cx="10" cy="10" r="6.75" strokeOpacity="0.22" />
      <path d="M10 3.25a6.75 6.75 0 0 1 6.75 6.75" />
    </svg>
  )
}

/**
 * Composer left: restrained 1.5px circular face with fine pinpoint eyes and subtle arc smile.
 */
export function EmojiIcon({
  className = 'h-[18px] w-[18px]',
  strokeWidth = 1.5,
  ...props
}: ChatIconProps) {
  return (
    <svg {...BASE_SVG_PROPS} strokeWidth={strokeWidth} className={className} {...props}>
      <circle cx="10" cy="10" r="7.25" />
      <circle cx="7.45" cy="8.7" r="0.85" fill="currentColor" stroke="none" />
      <circle cx="12.55" cy="8.7" r="0.85" fill="currentColor" stroke="none" />
      <path d="M7.35 12.1c.65.95 1.6 1.45 2.65 1.45s2-.5 2.65-1.45" />
    </svg>
  )
}

/**
 * Composer right: crisp optically centered upward arrow (1.75px refined architectural chevron).
 */
export function SendArrowIcon({
  className = 'h-4 w-4',
  strokeWidth = 1.75,
  ...props
}: ChatIconProps) {
  return (
    <svg {...BASE_SVG_PROPS} strokeWidth={strokeWidth} className={className} {...props}>
      <path d="M10 15V5.35" />
      <path d="M5.65 9.45 10 5.1l4.35 4.35" />
    </svg>
  )
}

/**
 * Top bar: refined three horizontal dots for external contact channels menu.
 */
export function MoreHorizontalIcon({
  className = 'h-[17px] w-[17px]',
  ...props
}: ChatIconProps) {
  return (
    <svg {...BASE_SVG_PROPS} stroke="none" className={className} {...props}>
      <circle cx="5" cy="10" r="1.15" fill="currentColor" />
      <circle cx="10" cy="10" r="1.15" fill="currentColor" />
      <circle cx="15" cy="10" r="1.15" fill="currentColor" />
    </svg>
  )
}

/**
 * Top bar (drawer mode): refined diagonal expand arrows.
 */
export function ExpandIcon({
  className = 'h-[15px] w-[15px]',
  strokeWidth = 1.5,
  ...props
}: ChatIconProps) {
  return (
    <svg {...BASE_SVG_PROPS} strokeWidth={strokeWidth} className={className} {...props}>
      <path d="M12.25 4.25h3.5v3.5" />
      <path d="M15.5 4.5 11.25 8.75" />
      <path d="M7.75 15.75h-3.5v-3.5" />
      <path d="M4.5 15.5 8.75 11.25" />
    </svg>
  )
}

/**
 * Ultra-fine close cross for drawer, strips, and lightbox.
 */
export function CloseIcon({
  className = 'h-[15px] w-[15px]',
  strokeWidth = 1.5,
  ...props
}: ChatIconProps) {
  return (
    <svg {...BASE_SVG_PROPS} strokeWidth={strokeWidth} className={className} {...props}>
      <path d="M5.5 5.5 14.5 14.5" />
      <path d="M14.5 5.5 5.5 14.5" />
    </svg>
  )
}

/**
 * Channel filter dropdown fine chevron.
 */
export function ChevronDownIcon({
  className = 'h-3.5 w-3.5',
  strokeWidth = 1.5,
  ...props
}: ChatIconProps) {
  return (
    <svg {...BASE_SVG_PROPS} strokeWidth={strokeWidth} className={className} {...props}>
      <path d="M5.75 8 10 12.25 14.25 8" />
    </svg>
  )
}

/**
 * External channel row right chevron.
 */
export function ChevronRightIcon({
  className = 'h-3.5 w-3.5',
  strokeWidth = 1.5,
  ...props
}: ChatIconProps) {
  return (
    <svg {...BASE_SVG_PROPS} strokeWidth={strokeWidth} className={className} {...props}>
      <path d="M8 5.75 12.25 10 8 14.25" />
    </svg>
  )
}

/**
 * Message action: graceful curved reply arrow.
 */
export function ReplyIcon({
  className = 'h-3.5 w-3.5',
  strokeWidth = 1.5,
  ...props
}: ChatIconProps) {
  return (
    <svg {...BASE_SVG_PROPS} strokeWidth={strokeWidth} className={className} {...props}>
      <path d="M7.75 6 3.75 9.75l4 3.75" />
      <path d="M4.25 9.75h7.25c2.65 0 4.5 1.75 4.5 4.25v.5" />
    </svg>
  )
}

/**
 * Message action: fine-line smiley with subtle top-right plus.
 */
export function ReactSmilePlusIcon({
  className = 'h-3.5 w-3.5',
  strokeWidth = 1.5,
  ...props
}: ChatIconProps) {
  return (
    <svg {...BASE_SVG_PROPS} strokeWidth={strokeWidth} className={className} {...props}>
      <path d="M16.65 11.1A6.75 6.75 0 1 1 8.9 3.35" />
      <circle cx="7.75" cy="9" r="0.75" fill="currentColor" stroke="none" />
      <circle cx="12.25" cy="9" r="0.75" fill="currentColor" stroke="none" />
      <path d="M7.5 12c.6.95 1.48 1.4 2.5 1.4s1.9-.45 2.5-1.4" />
      <path d="M14.75 3.25v4" />
      <path d="M12.75 5.25h4" />
    </svg>
  )
}

/**
 * Dropdown active selection fine checkmark.
 */
export function CheckIcon({
  className = 'h-3.5 w-3.5',
  strokeWidth = 1.5,
  ...props
}: ChatIconProps) {
  return (
    <svg {...BASE_SVG_PROPS} strokeWidth={strokeWidth} className={className} {...props}>
      <path d="M4.75 10.5 8.25 14l7-7.75" />
    </svg>
  )
}

/**
 * Fine plus for extended reaction picker trigger.
 */
export function PlusIcon({
  className = 'h-3.5 w-3.5',
  strokeWidth = 1.5,
  ...props
}: ChatIconProps) {
  return (
    <svg {...BASE_SVG_PROPS} strokeWidth={strokeWidth} className={className} {...props}>
      <path d="M10 4.75v10.5" />
      <path d="M4.75 10h10.5" />
    </svg>
  )
}

/**
 * Lightweight refresh icon for full-screen page mode.
 */
export function RefreshIcon({
  className = 'h-[15px] w-[15px]',
  strokeWidth = 1.5,
  ...props
}: ChatIconProps) {
  return (
    <svg {...BASE_SVG_PROPS} strokeWidth={strokeWidth} className={className} {...props}>
      <path d="M15.75 9.65a5.75 5.75 0 1 1-1.35-3.8" />
      <path d="M15.75 3.75v2.9h-2.9" />
    </svg>
  )
}

/**
 * Subtle retry arrow for failed sends and media reload.
 */
export function RetryIcon({
  className = 'h-3.5 w-3.5',
  strokeWidth = 1.5,
  ...props
}: ChatIconProps) {
  return (
    <svg {...BASE_SVG_PROPS} strokeWidth={strokeWidth} className={className} {...props}>
      <path d="M4.25 9.65a5.75 5.75 0 1 0 1.35-3.8" />
      <path d="M4.25 3.75v2.9h2.9" />
    </svg>
  )
}

/**
 * Subtle up/down arrows for load earlier / jump to latest controls.
 */
export function ArrowUpIcon({
  className = 'h-3 w-3',
  strokeWidth = 1.5,
  ...props
}: ChatIconProps) {
  return (
    <svg {...BASE_SVG_PROPS} strokeWidth={strokeWidth} className={className} {...props}>
      <path d="M10 15.25V4.75" />
      <path d="M5.75 9 10 4.75 14.25 9" />
    </svg>
  )
}

export function ArrowDownIcon({
  className = 'h-3.5 w-3.5',
  strokeWidth = 1.5,
  ...props
}: ChatIconProps) {
  return (
    <svg {...BASE_SVG_PROPS} strokeWidth={strokeWidth} className={className} {...props}>
      <path d="M10 4.75v10.5" />
      <path d="M5.75 11 10 15.25 14.25 11" />
    </svg>
  )
}

/**
 * Product card external link, bag, empty conversation bubble, and media placeholders.
 */
export function ExternalLinkIcon({
  className = 'h-3.5 w-3.5',
  strokeWidth = 1.5,
  ...props
}: ChatIconProps) {
  return (
    <svg {...BASE_SVG_PROPS} strokeWidth={strokeWidth} className={className} {...props}>
      <path d="M11.75 4.25h4v4" />
      <path d="M15.5 4.5 9.25 10.75" />
      <path d="M14.75 11.25v2.5a2 2 0 0 1-2 2h-6.5a2 2 0 0 1-2-2v-6.5a2 2 0 0 1 2-2h2.5" />
    </svg>
  )
}

export function BagIcon({
  className = 'h-4 w-4',
  strokeWidth = 1.5,
  ...props
}: ChatIconProps) {
  return (
    <svg {...BASE_SVG_PROPS} strokeWidth={strokeWidth} className={className} {...props}>
      <path d="M5 7.25h10l.85 8.2a1.25 1.25 0 0 1-1.24 1.3H5.39a1.25 1.25 0 0 1-1.24-1.3L5 7.25Z" />
      <path d="M7.5 7.25V5.75a2.5 2.5 0 0 1 5 0v1.5" />
    </svg>
  )
}

export function MessageBubbleIcon({
  className = 'h-[19px] w-[19px]',
  strokeWidth = 1.5,
  ...props
}: ChatIconProps) {
  return (
    <svg {...BASE_SVG_PROPS} strokeWidth={strokeWidth} className={className} {...props}>
      <path d="M16.5 9.65a6.35 6.35 0 0 1-9.3 5.62L3.5 16.25l1.05-3.42a6.35 6.35 0 1 1 11.95-3.18Z" />
    </svg>
  )
}

export function VideoIcon({
  className = 'h-4 w-4',
  strokeWidth = 1.5,
  ...props
}: ChatIconProps) {
  return (
    <svg {...BASE_SVG_PROPS} strokeWidth={strokeWidth} className={className} {...props}>
      <rect x="2.75" y="5.25" width="10" height="9.5" rx="2" />
      <path d="m12.75 8.5 4.5-2.25v7.5l-4.5-2.25" />
    </svg>
  )
}

export function AudioIcon({
  className = 'h-4 w-4',
  strokeWidth = 1.5,
  ...props
}: ChatIconProps) {
  return (
    <svg {...BASE_SVG_PROPS} strokeWidth={strokeWidth} className={className} {...props}>
      <path d="M4.25 11.5v-1.25a5.75 5.75 0 0 1 11.5 0v1.25" />
      <rect x="3.25" y="11" width="2.75" height="4.75" rx="1.25" />
      <rect x="14" y="11" width="2.75" height="4.75" rx="1.25" />
    </svg>
  )
}

export function FileIcon({
  className = 'h-4 w-4',
  strokeWidth = 1.5,
  ...props
}: ChatIconProps) {
  return (
    <svg {...BASE_SVG_PROPS} strokeWidth={strokeWidth} className={className} {...props}>
      <path d="M11.5 3.25H6.25a1.75 1.75 0 0 0-1.75 1.75v10a1.75 1.75 0 0 0 1.75 1.75h7.5a1.75 1.75 0 0 0 1.75-1.75V7.25l-4-4Z" />
      <path d="M11.5 3.25v4h4" />
    </svg>
  )
}

/**
 * Delivery status (Option B): delicate 1.5px open arc for sending/queued messages.
 */
export function StatusSendingIcon({
  className = 'h-[14px] w-[14px] animate-spin motion-reduce:animate-none',
  strokeWidth = 1.5,
  ...props
}: ChatIconProps) {
  return (
    <svg {...BASE_SVG_PROPS} strokeWidth={strokeWidth} className={className} {...props}>
      <path d="M10 3.75a6.25 6.25 0 1 1-4.88 2.35" />
    </svg>
  )
}

/**
 * Delivery status (Option B): 1.5px single checkmark for sent messages.
 */
export function StatusSentIcon({
  className = 'h-[14px] w-[14px]',
  strokeWidth = 1.5,
  ...props
}: ChatIconProps) {
  return (
    <svg {...BASE_SVG_PROPS} strokeWidth={strokeWidth} className={className} {...props}>
      <path d="M4.75 10.75 8.25 14.25 15.25 6.25" />
    </svg>
  )
}

/**
 * Delivery status (Option B): 1.5px double checkmark for delivered messages (champagne gold).
 */
export function StatusDeliveredIcon({
  className = 'h-[14px] w-[14px]',
  strokeWidth = 1.5,
  ...props
}: ChatIconProps) {
  return (
    <svg {...BASE_SVG_PROPS} strokeWidth={strokeWidth} className={className} {...props}>
      <path d="M2.6 10.75 5.85 14 12.1 6.25" />
      <path d="M8.6 12.5 10.1 14 16.6 6.25" />
    </svg>
  )
}

/**
 * Delivery status (Option B): 1.5px circle exclamation for failed messages.
 */
export function StatusFailedIcon({
  className = 'h-[14px] w-[14px]',
  strokeWidth = 1.5,
  ...props
}: ChatIconProps) {
  return (
    <svg {...BASE_SVG_PROPS} strokeWidth={strokeWidth} className={className} {...props}>
      <circle cx="10" cy="10" r="6.75" />
      <path d="M10 6.75v3.85" />
      <circle cx="10" cy="13.55" r="0.85" fill="currentColor" stroke="none" />
    </svg>
  )
}

/**
 * Customer avatar fallback: minimalist 1.5px user silhouette when name and email are absent.
 */
export function UserAvatarIcon({
  className = 'h-[14px] w-[14px]',
  strokeWidth = 1.5,
  ...props
}: ChatIconProps) {
  return (
    <svg {...BASE_SVG_PROPS} strokeWidth={strokeWidth} className={className} {...props}>
      <circle cx="10" cy="7.35" r="2.75" />
      <path d="M4.85 15.65c.75-2.25 2.65-3.55 5.15-3.55s4.4 1.3 5.15 3.55" />
    </svg>
  )
}

/**
 * Notification menu: refined 1.5px bell icon for desktop notifications toggle.
 */
export function BellIcon({
  className = 'h-[15px] w-[15px]',
  strokeWidth = 1.5,
  ...props
}: ChatIconProps) {
  return (
    <svg {...BASE_SVG_PROPS} strokeWidth={strokeWidth} className={className} {...props}>
      <path d="M14.75 11.75V8.8a4.75 4.75 0 1 0-9.5 0v2.95L4 13.75h12l-1.25-2Z" />
      <path d="M8.35 15.85a1.85 1.85 0 0 0 3.3 0" />
    </svg>
  )
}

/**
 * Notification menu: refined 1.5px speaker icon for message sound toggle.
 */
export function VolumeIcon({
  className = 'h-[15px] w-[15px]',
  strokeWidth = 1.5,
  ...props
}: ChatIconProps) {
  return (
    <svg {...BASE_SVG_PROPS} strokeWidth={strokeWidth} className={className} {...props}>
      <path d="M4.25 8.25h2.6l3.4-2.9v9.3l-3.4-2.9h-2.6a.75.75 0 0 1-.75-.75V9a.75.75 0 0 1 .75-.75Z" />
      <path d="M13 7.65a3.35 3.35 0 0 1 0 4.7" />
      <path d="M15.1 5.85a5.85 5.85 0 0 1 0 8.3" />
    </svg>
  )
}

/**
 * Notification menu: refined 1.5px muted speaker icon.
 */
export function VolumeMutedIcon({
  className = 'h-[15px] w-[15px]',
  strokeWidth = 1.5,
  ...props
}: ChatIconProps) {
  return (
    <svg {...BASE_SVG_PROPS} strokeWidth={strokeWidth} className={className} {...props}>
      <path d="M4.25 8.25h2.6l3.4-2.9v9.3l-3.4-2.9h-2.6a.75.75 0 0 1-.75-.75V9a.75.75 0 0 1 .75-.75Z" />
      <path d="m13 8 3.5 4" />
      <path d="m16.5 8-3.5 4" />
    </svg>
  )
}

/**
 * Message mutation menu: refined 1.5px fountain-pencil nib for editing a message.
 */
export function EditPencilIcon({
  className = 'h-3.5 w-3.5',
  strokeWidth = 1.5,
  ...props
}: ChatIconProps) {
  return (
    <svg {...BASE_SVG_PROPS} strokeWidth={strokeWidth} className={className} {...props}>
      <path d="M13.65 3.85a1.65 1.65 0 0 1 2.35 2.35L7.6 14.6l-3.35.9.9-3.35 8.5-8.3Z" />
      <path d="m12.1 5.4 2.35 2.35" />
    </svg>
  )
}

/**
 * Message mutation menu: refined 1.5px curved unsend/recall arrow.
 */
export function UnsendIcon({
  className = 'h-3.5 w-3.5',
  strokeWidth = 1.5,
  ...props
}: ChatIconProps) {
  return (
    <svg {...BASE_SVG_PROPS} strokeWidth={strokeWidth} className={className} {...props}>
      <path d="M7.25 6.25 3.75 9.75l3.5 3.5" />
      <path d="M4.25 9.75h7.4a4.1 4.1 0 0 1 0 8.2H9.25" />
    </svg>
  )
}
