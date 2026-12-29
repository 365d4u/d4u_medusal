'use client'

import { trackQuoteOpen } from '@/lib/tracking'

import {
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type MouseEvent as ReactMouseEvent,
} from 'react'
import {
  ArrowUp,
  ChevronUp,
  Heart,
  Loader2,
  MessageCircle,
  Minus,
  Plus,
  ShoppingBag,
  X,
} from 'lucide-react'
import { ContactChannelMenuPanel } from '@/components/storefront/ContactChannelMenuPanel'
import { SafeMediaImage } from '@/components/storefront/SafeMediaImage'
import type { ProductOptionGroup } from '@/lib/catalog-api'
import {
  notifyContactMenuOpened,
  shouldSuppressAccidentalChannelClick,
  subscribeContactMenuOpened,
  type FloatingContactGuardState,
} from '@/lib/floating-contact-bus'
import {
  formatFavoritesAriaLabel,
  formatFavoritesCount,
  normalizeFavoritesCount,
} from '@/lib/format'
import {
  isColorOptionGroup,
  resolveColorSwatch,
  shouldUseSegmentedOptionBar,
  type PdpPriceDisplayState,
} from '@/lib/pdp-option-swatches'
import {
  formatStickyVariantSummary,
  resolveStickyBarAction,
} from '@/lib/pdp-sticky-bar'

const NOISE_OPTION_VALUE_PATTERN = /^default(?:\s+title)?$/i

export interface ProductStickyActionBarProps {
  visible: boolean
  productId?: string
  productTitle: string
  thumbnailUrl: string | null
  priceState: PdpPriceDisplayState
  selectedOptions: Record<string, string>
  optionGroups?: ProductOptionGroup[]
  selection?: Record<string, string>
  onSelectOption?: (optionId: string, value: string) => void
  isOptionValueAvailable?: (optionId: string, value: string) => boolean
  inStock: boolean
  quantity: number
  onQuantityChange: (nextQuantity: number) => void
  isSubmitting: boolean
  onAddToBag: () => void
  onEditOptions: () => void
  onAskAtelier: () => void
  customQuoteCtaLabel?: string
  productHandle?: string
  savedInWishlist: boolean
  favoritesCount?: number
  wishlistBusy: boolean
  onWishlistClick: () => void
}

export function ProductStickyActionBar({
  visible,
  productId,
  productTitle,
  thumbnailUrl,
  priceState,
  selectedOptions,
  optionGroups = [],
  selection = {},
  onSelectOption,
  isOptionValueAvailable,
  inStock,
  quantity,
  onQuantityChange,
  isSubmitting,
  onAddToBag,
  onEditOptions,
  onAskAtelier,
  customQuoteCtaLabel,
  productHandle,
  savedInWishlist,
  favoritesCount = 0,
  wishlistBusy,
  onWishlistClick,
}: ProductStickyActionBarProps) {
  const tabIndex = visible ? 0 : -1
  const popoverId = useId()
  const quotePopoverId = useId()
  const [optionsOpen, setOptionsOpen] = useState(false)
  const [quoteMenuOpen, setQuoteMenuOpen] = useState(false)
  const popoverRef = useRef<HTMLDivElement | null>(null)
  const desktopTriggerRef = useRef<HTMLButtonElement | null>(null)
  const mobileTriggerRef = useRef<HTMLButtonElement | null>(null)
  const quotePopoverRef = useRef<HTMLDivElement | null>(null)
  const quoteBodyRef = useRef<HTMLDivElement | null>(null)
  const desktopQuoteTriggerRef = useRef<HTMLButtonElement | null>(null)
  const mobileQuoteTriggerRef = useRef<HTMLButtonElement | null>(null)
  const activeQuoteTriggerRef = useRef<HTMLButtonElement | null>(null)
  const quoteOpenGuardRef = useRef<FloatingContactGuardState | null>(null)

  const variantSummary = formatStickyVariantSummary(selectedOptions, 44)
  const mobileVariantSummary = formatStickyVariantSummary(selectedOptions, 26)

  const selectableOptionGroups = useMemo(() => {
    if (priceState.kind === 'custom_quote') return []
    return optionGroups.filter((group) =>
      group.values.some(
        (v) => !NOISE_OPTION_VALUE_PATTERN.test((v.label || v.value).trim())
      )
    )
  }, [priceState.kind, optionGroups])

  const hasOptionsPopover =
    priceState.kind !== 'custom_quote' &&
    selectableOptionGroups.length > 0 &&
    typeof onSelectOption === 'function'

  const closeQuoteMenu = useCallback((restoreFocus: boolean) => {
    setQuoteMenuOpen(false)
    quoteOpenGuardRef.current = null
    const trigger = activeQuoteTriggerRef.current
    if (restoreFocus && trigger) {
      requestAnimationFrame(() => {
        if (!trigger.isConnected) return
        if (trigger.closest('[aria-hidden="true"]')) return
        const style = window.getComputedStyle(trigger)
        if (style.display === 'none' || style.visibility === 'hidden') return
        const rect = trigger.getBoundingClientRect()
        if (rect.width > 0 && rect.height > 0) {
          trigger.focus({ preventScroll: true })
        }
      })
    }
  }, [])

  // Auto-dismiss popovers whenever sticky bar hides or becomes unavailable
  useEffect(() => {
    if (!visible || !hasOptionsPopover) {
      setOptionsOpen(false)
    }
    if (!visible || priceState.kind !== 'custom_quote') {
      setQuoteMenuOpen(false)
    }
  }, [visible, hasOptionsPopover, priceState.kind])

  // Mutual exclusion: close sticky quote menu if FloatingContactWidget or primary PDP CTA menu opens
  useEffect(() => {
    if (priceState.kind !== 'custom_quote') return
    return subscribeContactMenuOpened('pdp_sticky_custom_quote_cta', () => {
      closeQuoteMenu(false)
    })
  }, [priceState.kind, closeQuoteMenu])

  // Focus first channel & reset scrollTop when sticky quote menu opens
  useEffect(() => {
    if (!quoteMenuOpen) return
    const frameId = requestAnimationFrame(() => {
      if (quoteBodyRef.current) {
        quoteBodyRef.current.scrollTop = 0
      }
      const firstChannel = quotePopoverRef.current?.querySelector<HTMLElement>(
        '[data-contact-channel-action="true"], [data-contact-channel-more-options="true"]'
      )
      firstChannel?.focus({ preventScroll: true })
    })
    return () => cancelAnimationFrame(frameId)
  }, [quoteMenuOpen])

  // Auto-dismiss quote menu on outside pointerdown or Escape key
  useEffect(() => {
    if (!quoteMenuOpen) return

    const handlePointerDown = (event: PointerEvent) => {
      const target = event.target as Node | null
      if (!target) return
      if (quotePopoverRef.current?.contains(target)) return
      if (desktopQuoteTriggerRef.current?.contains(target)) return
      if (mobileQuoteTriggerRef.current?.contains(target)) return
      closeQuoteMenu(false)
    }

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.defaultPrevented) return
      event.preventDefault()
      closeQuoteMenu(true)
    }

    document.addEventListener('pointerdown', handlePointerDown)
    window.addEventListener('keydown', handleKeyDown)
    return () => {
      document.removeEventListener('pointerdown', handlePointerDown)
      window.removeEventListener('keydown', handleKeyDown)
    }
  }, [quoteMenuOpen, closeQuoteMenu])

  // Auto-dismiss popover on outside pointerdown or Escape key
  useEffect(() => {
    if (!optionsOpen) return

    const handlePointerDown = (event: PointerEvent) => {
      const target = event.target as Node | null
      if (!target) return
      if (popoverRef.current?.contains(target)) return
      if (desktopTriggerRef.current?.contains(target)) return
      if (mobileTriggerRef.current?.contains(target)) return
      setOptionsOpen(false)
    }

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault()
        setOptionsOpen(false)
      }
    }

    document.addEventListener('pointerdown', handlePointerDown)
    document.addEventListener('keydown', handleKeyDown)
    return () => {
      document.removeEventListener('pointerdown', handlePointerDown)
      document.removeEventListener('keydown', handleKeyDown)
    }
  }, [optionsOpen])

  const action = resolveStickyBarAction({
    priceState,
    inStock,
    isSubmitting,
    formattedTotal:
      priceState.kind === 'priced' ? priceState.totalFormatted : null,
  })

  const showDesktopStepper = priceState.kind === 'priced' && inStock

  const handleAddClick = () => {
    setOptionsOpen(false)
    onAddToBag()
  }

  const handleCustomQuoteClick = (
    event: ReactMouseEvent<HTMLButtonElement>
  ) => {
    setOptionsOpen(false)
    activeQuoteTriggerRef.current = event.currentTarget
    const pointerType =
      typeof (event.nativeEvent as PointerEvent).pointerType === 'string'
        ? (event.nativeEvent as PointerEvent).pointerType
        : ''
    if (quoteMenuOpen) {
      if (
        shouldSuppressAccidentalChannelClick(quoteOpenGuardRef.current, {
          now: performance.now(),
          detail: event.detail,
          clientX: event.clientX,
          clientY: event.clientY,
          pointerType,
        })
      ) {
        event.preventDefault()
        return
      }
      closeQuoteMenu(true)
      return
    }
    const isPointerOpen =
      event.detail > 0 ||
      pointerType === 'mouse' ||
      pointerType === 'touch' ||
      pointerType === 'pen'
    quoteOpenGuardRef.current = isPointerOpen
      ? {
          openedAt: performance.now(),
          x: event.clientX,
          y: event.clientY,
        }
      : null
    notifyContactMenuOpened('pdp_sticky_custom_quote_cta')
    trackQuoteOpen()
    setQuoteMenuOpen(true)
  }

  const handleQuotePanelClickCapture = useCallback(
    (event: ReactMouseEvent<HTMLDivElement>) => {
      const target = event.target as HTMLElement | null
      if (!target?.closest('a')) return
      const pointerType =
        typeof (event.nativeEvent as PointerEvent).pointerType === 'string'
          ? (event.nativeEvent as PointerEvent).pointerType
          : ''
      if (
        shouldSuppressAccidentalChannelClick(quoteOpenGuardRef.current, {
          now: performance.now(),
          detail: event.detail,
          clientX: event.clientX,
          clientY: event.clientY,
          pointerType,
        })
      ) {
        event.preventDefault()
        event.stopPropagation()
      }
    },
    []
  )

  const handleJumpToPhotos = () => {
    setOptionsOpen(false)
    onEditOptions()
  }

  const checkAvailable = (optionId: string, value: string): boolean => {
    if (!isOptionValueAvailable) return true
    return isOptionValueAvailable(optionId, value)
  }

  return (
    <aside
      aria-label="Quick purchase bar"
      aria-hidden={!visible}
      data-pdp-sticky-bar="true"
      data-pdp-sticky-visible={visible ? 'true' : 'false'}
      className={`fixed inset-x-0 bottom-[calc(71px+max(0.5rem,env(safe-area-inset-bottom,0px)))] md:bottom-0 z-[40] border-t border-[#e5e2dc] bg-white shadow-[0_-4px_20px_rgba(17,17,17,0.06)] pb-0 md:pb-[env(safe-area-inset-bottom,0px)] transition-[transform,opacity] duration-300 ease-[cubic-bezier(0.22,1,0.36,1)] motion-reduce:transition-none will-change-transform ${
        visible
          ? 'translate-y-0 opacity-100'
          : 'translate-y-full opacity-0 pointer-events-none'
      }`}
    >
      {/* In-Place Upward Custom Quote Contact Channel Menu (anchored directly above sticky Request Quote CTA) */}
      {quoteMenuOpen && action.kind === 'custom_quote' && visible ? (
        <div
          data-testid="pdp-sticky-quote-popover-anchor"
          className="pointer-events-none absolute inset-x-0 bottom-full z-10"
        >
          <div className="mx-auto max-w-[1280px] px-3 sm:px-4 md:px-6 lg:px-8 pb-2.5 flex justify-end">
            <ContactChannelMenuPanel
            trackingPlacement="pdp_custom_cta"
            productHandle={productHandle}
              id={quotePopoverId}
              panelRef={quotePopoverRef}
              bodyRef={quoteBodyRef}
              pageType="pdp_custom"
              productId={productId}
              productContext={{
                productId,
                handle: productHandle,
                title: productTitle,
                imageUrl: thumbnailUrl ?? undefined,
              }}
              testIdPrefix="pdp-sticky-quote"
              placement="top"
              tabIndex={tabIndex}
              onClickCapture={handleQuotePanelClickCapture}
              onChannelSelect={() => closeQuoteMenu(false)}
              onNavigateLinkClick={() => closeQuoteMenu(false)}
              className="pointer-events-auto w-[320px] max-w-[calc(100vw-24px)] max-h-[calc(100dvh-env(safe-area-inset-bottom,0px)-172px)] md:max-h-[calc(100dvh-env(safe-area-inset-bottom,0px)-92px)]"
            />
          </div>
        </div>
      ) : null}

      {/* In-Place Upward Variant Selector Popover (Desktop anchored left, Mobile full-width upward sheet) */}
      {optionsOpen && hasOptionsPopover && visible ? (
        <div className="pointer-events-none absolute inset-x-0 bottom-full z-10">
          <div className="mx-auto max-w-[1280px] md:px-6 lg:px-8 md:pb-3">
            <div
              ref={popoverRef}
              id={popoverId}
              role="dialog"
              aria-label="Select product options"
              data-pdp-sticky-options-popover="true"
              className="pointer-events-auto w-full max-h-[60dvh] overflow-y-auto rounded-t-2xl border-t border-x border-[#e5e2dc] bg-white shadow-[0_-12px_36px_rgba(17,17,17,0.12)] md:w-[420px] md:max-w-[calc(100vw-32px)] md:max-h-[70vh] md:rounded-2xl md:border"
            >
              {/* Compact Header Row */}
              <div className="sticky top-0 z-10 flex items-center justify-between gap-3 border-b border-[#ece9e2] bg-white px-4 py-3 sm:px-5">
                <div className="flex flex-wrap items-baseline gap-x-2.5 gap-y-0.5 min-w-0">
                  <span className="text-[13.5px] font-semibold tracking-[-0.01em] text-[#111111]">
                    Select Options
                  </span>
                  {priceState.kind === 'priced' ? (
                    <>
                      <span
                        data-pdp-sticky-popover-price="true"
                        className="text-[14px] font-semibold text-[#111111] tabular-nums"
                      >
                        {priceState.unitFormatted}
                      </span>
                      <span
                        className={`text-[12px] font-medium ${
                          inStock ? 'text-[#4a4a4a]' : 'text-[#b42336]'
                        }`}
                      >
                        {inStock ? 'In Stock' : 'Out of Stock'}
                      </span>
                    </>
                  ) : null}
                </div>

                <button
                  type="button"
                  tabIndex={tabIndex}
                  aria-label="Close options selector"
                  data-pdp-sticky-options-close="true"
                  onClick={() => setOptionsOpen(false)}
                  className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-full border border-[#ece9e2] bg-white text-[#595959] hover:border-[#111111] hover:text-[#111111] transition-colors cursor-pointer"
                >
                  <X className="h-4 w-4" strokeWidth={1.85} />
                </button>
              </div>

              {/* Proposal-C Option Controls (Metallic Swatches + Segmented Bars + Wrapping Pills) */}
              <div className="flex flex-col gap-5 px-4 pt-4 pb-6 sm:px-5">
                {selectableOptionGroups.map((group) => {
                  const currentVal = selection[group.id] ?? ''
                  const currentLabel =
                    group.values.find((v) => v.value === currentVal)?.label ??
                    currentVal
                  const isColor = isColorOptionGroup(group.title, group.values)
                  const useSegmented = shouldUseSegmentedOptionBar(group)

                  return (
                    <fieldset
                      key={group.id}
                      className="border-0 m-0 p-0"
                    >
                      <legend className="mb-2.5 flex items-center gap-1.5 text-[12.5px] text-[#595959] p-0">
                        <span className="font-medium">
                          {isColor || !useSegmented
                            ? `${group.title}:`
                            : group.title}
                        </span>
                        {isColor || !useSegmented ? (
                          <span
                            data-pdp-sticky-selected-option={group.id}
                            className="font-semibold text-[#111111]"
                          >
                            {currentLabel}
                          </span>
                        ) : null}
                      </legend>

                      {isColor ? (
                        <div className="flex flex-wrap items-center gap-3.5 px-1 py-1">
                          {group.values.map((opt) => {
                            const isSelected = currentVal === opt.value
                            const available = checkAvailable(group.id, opt.value)
                            const swatch =
                              resolveColorSwatch(opt.label) ??
                              resolveColorSwatch(opt.value)

                            if (!swatch) {
                              return (
                                <button
                                  key={opt.value}
                                  type="button"
                                  tabIndex={tabIndex}
                                  data-pdp-sticky-option-value={opt.value}
                                  disabled={!available}
                                  aria-pressed={isSelected}
                                  onClick={() =>
                                    onSelectOption?.(group.id, opt.value)
                                  }
                                  className={`rounded-full px-3.5 py-2 text-[12.5px] font-medium border transition-colors cursor-pointer disabled:opacity-35 disabled:cursor-not-allowed ${
                                    isSelected
                                      ? 'border-[#111111] bg-[#111111] text-white'
                                      : 'border-[#e5e2dc] bg-white text-[#111111] hover:border-[#111111]'
                                  }`}
                                >
                                  {opt.label}
                                </button>
                              )
                            }

                            return (
                              <button
                                key={opt.value}
                                type="button"
                                tabIndex={tabIndex}
                                data-pdp-sticky-swatch="true"
                                data-pdp-swatch-kind={swatch.kind}
                                data-pdp-sticky-option-value={opt.value}
                                disabled={!available}
                                aria-label={`${group.title}: ${opt.label}`}
                                aria-pressed={isSelected}
                                title={opt.label}
                                onClick={() =>
                                  onSelectOption?.(group.id, opt.value)
                                }
                                className={`relative h-9 w-9 rounded-full p-0 border-0 transition-all cursor-pointer disabled:opacity-30 disabled:cursor-not-allowed ${
                                  isSelected
                                    ? 'ring-[1.5px] ring-[#111111] ring-offset-[3px] ring-offset-white'
                                    : 'hover:ring-[1.5px] hover:ring-[#b8b4ab] hover:ring-offset-[2px] hover:ring-offset-white'
                                }`}
                              >
                                <span
                                  className="block h-full w-full rounded-full"
                                  style={{
                                    background: swatch.background,
                                    boxShadow: `inset 0 0 0 1px ${swatch.borderColor}`,
                                  }}
                                />
                              </button>
                            )
                          })}
                        </div>
                      ) : useSegmented ? (
                        <div
                          data-pdp-sticky-segmented-bar="true"
                          className={`grid rounded-full border border-[#e5e2dc] bg-[#faf9f6] p-1 gap-1 ${
                            group.values.length === 3
                              ? 'grid-cols-3'
                              : 'grid-cols-2'
                          }`}
                        >
                          {group.values.map((opt) => {
                            const isSelected = currentVal === opt.value
                            const available = checkAvailable(group.id, opt.value)
                            return (
                              <button
                                key={opt.value}
                                type="button"
                                tabIndex={tabIndex}
                                data-pdp-sticky-option-value={opt.value}
                                disabled={!available}
                                aria-pressed={isSelected}
                                onClick={() =>
                                  onSelectOption?.(group.id, opt.value)
                                }
                                className={`rounded-full px-3 py-2 text-[12.5px] transition-all cursor-pointer disabled:opacity-35 disabled:cursor-not-allowed truncate ${
                                  isSelected
                                    ? 'border border-[#111111] bg-white font-semibold text-[#111111] shadow-2xs'
                                    : 'border border-transparent bg-transparent font-medium text-[#595959] hover:text-[#111111]'
                                }`}
                              >
                                {opt.label}
                              </button>
                            )
                          })}
                        </div>
                      ) : (
                        <div className="flex flex-wrap gap-2">
                          {group.values.map((opt) => {
                            const isSelected = currentVal === opt.value
                            const available = checkAvailable(group.id, opt.value)
                            return (
                              <button
                                key={opt.value}
                                type="button"
                                tabIndex={tabIndex}
                                data-pdp-sticky-option-value={opt.value}
                                disabled={!available}
                                aria-pressed={isSelected}
                                onClick={() =>
                                  onSelectOption?.(group.id, opt.value)
                                }
                                className={`rounded-full px-3.5 py-1.5 text-[12.5px] font-medium border transition-colors cursor-pointer disabled:opacity-35 disabled:cursor-not-allowed ${
                                  isSelected
                                    ? 'border-[#111111] bg-[#111111] text-white'
                                    : 'border-[#e5e2dc] bg-white text-[#111111] hover:border-[#111111]'
                                }`}
                              >
                                {opt.label}
                              </button>
                            )
                          })}
                        </div>
                      )}
                    </fieldset>
                  )
                })}
              </div>

              {/* Subtle Bottom Row: Optional Jump to Photos + Done */}
              <div className="flex items-center justify-between gap-3 border-t border-[#ece9e2] bg-[#faf9f6] px-4 py-2.5 sm:px-5">
                <button
                  type="button"
                  tabIndex={tabIndex}
                  data-pdp-sticky-jump-photos="true"
                  onClick={handleJumpToPhotos}
                  className="inline-flex items-center gap-1 border-0 bg-transparent p-0 text-[12px] font-medium text-[#666666] hover:text-[#111111] transition-colors cursor-pointer"
                >
                  <span>Jump to photos</span>
                  <ArrowUp className="h-3 w-3" strokeWidth={1.9} />
                </button>

                <button
                  type="button"
                  tabIndex={tabIndex}
                  data-pdp-sticky-options-done="true"
                  onClick={() => setOptionsOpen(false)}
                  className="inline-flex h-8 items-center justify-center rounded-full bg-[#111111] px-4 text-[12.5px] font-semibold text-white hover:bg-[#262626] transition-colors cursor-pointer"
                >
                  Done
                </button>
              </div>
            </div>
          </div>
        </div>
      ) : null}

      {/* Desktop Bar (>= md) */}
      <div className="hidden md:flex mx-auto max-w-[1280px] items-center justify-between gap-4 px-6 lg:px-8 py-3">
        {/* Left Cluster: 44x44 Thumbnail + Stacked Title & In-Place Variant Selector Trigger */}
        <div className="flex items-center gap-3.5 min-w-0">
          <div className="h-11 w-11 shrink-0 overflow-hidden rounded-lg border border-[#ece9e2] bg-[#f7f6f3]">
            <SafeMediaImage
              src={thumbnailUrl}
              alt={productTitle}
              className="h-full w-full object-cover block"
            />
          </div>

          <div className="min-w-0">
            <p className="m-0 text-[14px] font-semibold leading-[1.3] text-[#111111] truncate max-w-[340px] lg:max-w-[440px]">
              {productTitle}
            </p>
            {hasOptionsPopover ? (
              <button
                ref={desktopTriggerRef}
                type="button"
                tabIndex={tabIndex}
                data-pdp-sticky-options-trigger="true"
                aria-expanded={optionsOpen}
                aria-haspopup="dialog"
                aria-controls={optionsOpen ? popoverId : undefined}
                onClick={() => setOptionsOpen((prev) => !prev)}
                className="mt-0.5 inline-flex max-w-full items-center gap-1.5 border-0 bg-transparent p-0 text-[12px] text-[#595959] hover:text-[#111111] transition-colors cursor-pointer"
              >
                <span
                  data-pdp-sticky-variant-summary="true"
                  className="truncate"
                >
                  {variantSummary ?? 'Select options'}
                </span>
                <span aria-hidden="true" className="shrink-0 text-[#b0aba2]">
                  ·
                </span>
                <span className="inline-flex shrink-0 items-center gap-0.5 font-medium text-[#111111]">
                  <span>Change</span>
                  <ChevronUp
                    className={`h-3.5 w-3.5 transition-transform duration-200 ${
                      optionsOpen ? 'rotate-180' : 'rotate-0'
                    }`}
                    strokeWidth={2}
                  />
                </span>
              </button>
            ) : null}
          </div>
        </div>

        {/* Right Cluster: Price + Compact Stepper + Obsidian CTA + Circular Wishlist */}
        <div className="flex items-center gap-3 shrink-0">
          {/* Live Price Readout */}
          <div className="flex items-baseline gap-2 tabular-nums pr-1">
            {priceState.kind === 'priced' ? (
              <>
                <span
                  data-pdp-sticky-price="true"
                  className="text-[16px] font-semibold tracking-[-0.01em] text-[#111111]"
                >
                  {priceState.unitFormatted}
                </span>
                {priceState.compareAtFormatted ? (
                  <span className="text-[13px] line-through text-[#999999]">
                    {priceState.compareAtFormatted}
                  </span>
                ) : null}
              </>
            ) : priceState.kind === 'custom_quote' ? (
              <div className="flex flex-col items-end text-right tabular-nums">
                <span
                  data-pdp-sticky-price="true"
                  className="text-[15px] font-semibold leading-[1.2] text-[#111111] whitespace-nowrap"
                >
                  {priceState.label}
                </span>
                {priceState.customPricingDisplay?.deposit_amount_label ? (
                  <span
                    data-pdp-sticky-deposit="true"
                    className="mt-0.5 text-[11.5px] leading-[1.2] font-normal text-[#595959] whitespace-nowrap"
                  >
                    {priceState.customPricingDisplay.card_secondary_label}
                  </span>
                ) : null}
              </div>
            ) : (
              <span
                data-pdp-sticky-price="true"
                className="text-[14.5px] font-semibold text-[#737373]"
              >
                {priceState.label}
              </span>
            )}
          </div>

          {/* Compact Quantity Stepper (Standard Buyable Only, synced 1:1) */}
          {showDesktopStepper ? (
            <div
              aria-label="Sticky bar quantity"
              className="inline-flex h-10 shrink-0 items-center rounded-full border border-[#e5e2dc] bg-white px-1"
            >
              <button
                type="button"
                tabIndex={tabIndex}
                aria-label="Decrease quantity"
                disabled={quantity <= 1 || isSubmitting}
                onClick={() => onQuantityChange(Math.max(1, quantity - 1))}
                className="inline-flex h-8 w-7 items-center justify-center text-[#111111] disabled:opacity-35 cursor-pointer"
              >
                <Minus className="h-3 w-3" strokeWidth={2} />
              </button>
              <span
                data-pdp-sticky-qty="true"
                className="w-6 text-center text-[13px] font-semibold text-[#111111] tabular-nums"
              >
                {quantity}
              </span>
              <button
                type="button"
                tabIndex={tabIndex}
                aria-label="Increase quantity"
                disabled={quantity >= 20 || isSubmitting}
                onClick={() => onQuantityChange(Math.min(20, quantity + 1))}
                className="inline-flex h-8 w-7 items-center justify-center text-[#111111] disabled:opacity-35 cursor-pointer"
              >
                <Plus className="h-3 w-3" strokeWidth={2} />
              </button>
            </div>
          ) : null}

          {/* Primary Obsidian Pill CTA */}
          {action.kind === 'custom_quote' ? (
            <button
              ref={desktopQuoteTriggerRef}
              type="button"
              onClick={handleCustomQuoteClick}
              tabIndex={tabIndex}
              aria-haspopup="dialog"
              aria-expanded={quoteMenuOpen}
              aria-controls={quoteMenuOpen ? quotePopoverId : undefined}
              data-pdp-sticky-cta="true"
              data-track-id="get_price_cta"
              className="inline-flex h-11 items-center justify-center gap-2 rounded-full bg-[#111111] px-6 text-[14px] font-semibold text-white whitespace-nowrap hover:bg-[#222222] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#111111] focus-visible:ring-offset-2 transition-colors cursor-pointer"
            >
              <span>{customQuoteCtaLabel ?? action.desktopLabel}</span>
            </button>
          ) : action.kind === 'unavailable' ? (
            <button
              type="button"
              tabIndex={tabIndex}
              data-pdp-sticky-cta="true"
              onClick={onAskAtelier}
              className="inline-flex h-11 items-center justify-center gap-2 rounded-full bg-[#111111] px-6 text-[14px] font-semibold text-white whitespace-nowrap hover:bg-[#222222] transition-colors cursor-pointer"
            >
              <MessageCircle className="h-4 w-4 shrink-0" strokeWidth={1.8} />
              <span>{action.desktopLabel}</span>
            </button>
          ) : (
            <button
              type="button"
              tabIndex={tabIndex}
              data-pdp-sticky-cta="true"
              data-track-id="add_to_cart_cta"
              disabled={action.disabled}
              onClick={handleAddClick}
              className="inline-flex h-11 items-center justify-center gap-2 rounded-full bg-[#111111] px-6 text-[14px] font-semibold text-white whitespace-nowrap hover:bg-[#222222] disabled:bg-[#a3a3a3] disabled:cursor-not-allowed transition-colors cursor-pointer tabular-nums"
            >
              {isSubmitting ? (
                <Loader2
                  className="h-4 w-4 animate-spin shrink-0"
                  strokeWidth={2}
                />
              ) : (
                <ShoppingBag className="h-4 w-4 shrink-0" strokeWidth={1.8} />
              )}
              <span>{action.desktopLabel}</span>
            </button>
          )}

          {/* Wishlist Heart Pill (synced 1:1) */}
          {(() => {
            const safeFavoritesCount = normalizeFavoritesCount(favoritesCount)
            const hasFavorites = safeFavoritesCount > 0
            return (
              <button
                type="button"
                tabIndex={tabIndex}
                onClick={onWishlistClick}
                disabled={wishlistBusy}
                aria-label={
                  hasFavorites
                    ? `${savedInWishlist ? 'Remove from wishlist' : 'Save to wishlist'} (${formatFavoritesAriaLabel(safeFavoritesCount)})`
                    : savedInWishlist
                      ? 'Remove from wishlist'
                      : 'Save to wishlist'
                }
                aria-pressed={savedInWishlist}
                className={`inline-flex h-10 shrink-0 items-center justify-center rounded-full border bg-white transition-colors cursor-pointer disabled:opacity-50 ${
                  hasFavorites ? 'px-3 gap-1.5' : 'w-10'
                } ${
                  savedInWishlist
                    ? 'border-[#0B0B0B] text-[#0B0B0B]'
                    : 'border-[#E5E5E5] text-[#0B0B0B] hover:border-[#0B0B0B]'
                }`}
              >
                <Heart
                  aria-hidden="true"
                  className={`h-[16px] w-[16px] shrink-0 ${
                    savedInWishlist ? 'fill-[#C81E1E] text-[#C81E1E]' : 'text-[#0B0B0B]'
                  }`}
                  strokeWidth={1.75}
                />
                {hasFavorites ? (
                  <span className="text-[12.5px] leading-none font-medium tabular-nums whitespace-nowrap">
                    {formatFavoritesCount(safeFavoritesCount)}
                  </span>
                ) : null}
              </button>
            )
          })()}
        </div>
      </div>

      {/* Mobile Compact Single-Row Bar (< md) */}
      <div className="flex md:hidden items-center justify-between gap-3 px-4 py-2.5">
        <div className="min-w-0 flex-1">
          <div className="flex items-baseline gap-1.5 tabular-nums">
            {priceState.kind === 'priced' ? (
              <>
                <span
                  data-pdp-sticky-price-mobile="true"
                  className="text-[15.5px] font-semibold leading-[1.2] text-[#111111]"
                >
                  {priceState.unitFormatted}
                </span>
                {priceState.compareAtFormatted ? (
                  <span className="text-[12px] line-through text-[#999999]">
                    {priceState.compareAtFormatted}
                  </span>
                ) : null}
              </>
            ) : priceState.kind === 'custom_quote' ? (
              <span
                data-pdp-sticky-price-mobile="true"
                className="block text-[14px] font-semibold leading-[1.25] text-[#111111]"
              >
                {priceState.label.includes(' – ') ? (
                  <>
                    <span className="inline-block whitespace-nowrap">
                      {priceState.label.split(' – ')[0]} –
                    </span>{' '}
                    <span className="inline-block whitespace-nowrap">
                      {priceState.label.split(' – ').slice(1).join(' – ')}
                    </span>
                  </>
                ) : (
                  <span className="inline-block whitespace-nowrap">
                    {priceState.label}
                  </span>
                )}
              </span>
            ) : (
              <span
                data-pdp-sticky-price-mobile="true"
                className="text-[14.5px] font-semibold leading-[1.2] text-[#737373]"
              >
                {priceState.label}
              </span>
            )}
          </div>

          {hasOptionsPopover ? (
            <button
              ref={mobileTriggerRef}
              type="button"
              tabIndex={tabIndex}
              data-pdp-sticky-options-trigger-mobile="true"
              aria-expanded={optionsOpen}
              aria-haspopup="dialog"
              aria-controls={optionsOpen ? popoverId : undefined}
              onClick={() => setOptionsOpen((prev) => !prev)}
              className="mt-0.5 inline-flex max-w-full items-center gap-1 border-0 bg-transparent p-0 text-[11.5px] leading-[1.3] text-[#595959] hover:text-[#111111] transition-colors cursor-pointer text-left"
            >
              <span
                data-pdp-sticky-variant-summary-mobile="true"
                className="truncate"
              >
                {mobileVariantSummary ?? 'Select options'}
              </span>
              <span aria-hidden="true" className="shrink-0 text-[#b0aba2]">
                ·
              </span>
              <span className="inline-flex shrink-0 items-center gap-0.5 font-medium text-[#111111]">
                <span>Change</span>
                <ChevronUp
                  className={`h-3 w-3 transition-transform duration-200 ${
                    optionsOpen ? 'rotate-180' : 'rotate-0'
                  }`}
                  strokeWidth={2}
                />
              </span>
            </button>
          ) : priceState.kind === 'custom_quote' &&
            priceState.customPricingDisplay?.deposit_amount_label ? (
            <p
              data-pdp-sticky-deposit-mobile="true"
              className="m-0 mt-0.5 text-[11.5px] leading-[1.3] text-[#595959] break-words tabular-nums"
            >
              {priceState.customPricingDisplay.card_secondary_label}
            </p>
          ) : (
            <p className="m-0 mt-0.5 text-[11.5px] leading-[1.3] text-[#666666] truncate">
              {productTitle}
            </p>
          )}
        </div>

        <div className="shrink-0">
          {action.kind === 'custom_quote' ? (
            <button
              ref={mobileQuoteTriggerRef}
              type="button"
              onClick={handleCustomQuoteClick}
              tabIndex={tabIndex}
              aria-haspopup="dialog"
              aria-expanded={quoteMenuOpen}
              aria-controls={quoteMenuOpen ? quotePopoverId : undefined}
              data-pdp-sticky-cta-mobile="true"
              data-track-id="get_price_cta"
              className="inline-flex min-h-[44px] items-center justify-center rounded-full bg-[#111111] px-5 text-[13.5px] font-medium text-white whitespace-nowrap hover:bg-[#222222] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#111111] focus-visible:ring-offset-2 transition-colors cursor-pointer"
            >
              {customQuoteCtaLabel ?? action.mobileLabel}
            </button>
          ) : action.kind === 'unavailable' ? (
            <button
              type="button"
              tabIndex={tabIndex}
              data-pdp-sticky-cta-mobile="true"
              onClick={onAskAtelier}
              className="inline-flex min-h-[44px] items-center justify-center rounded-full bg-[#111111] px-5 text-[13.5px] font-medium text-white whitespace-nowrap hover:bg-[#222222] transition-colors cursor-pointer"
            >
              {action.mobileLabel}
            </button>
          ) : (
            <button
              type="button"
              tabIndex={tabIndex}
              data-pdp-sticky-cta-mobile="true"
              data-track-id="add_to_cart_cta"
              disabled={action.disabled}
              onClick={handleAddClick}
              className="inline-flex min-h-[44px] items-center justify-center gap-1.5 rounded-full bg-[#111111] px-5 text-[13.5px] font-medium text-white whitespace-nowrap hover:bg-[#222222] disabled:bg-[#a3a3a3] disabled:cursor-not-allowed transition-colors cursor-pointer"
            >
              {isSubmitting ? (
                <Loader2
                  className="h-3.5 w-3.5 animate-spin shrink-0"
                  strokeWidth={2}
                />
              ) : null}
              <span>{action.mobileLabel}</span>
            </button>
          )}
        </div>
      </div>
    </aside>
  )
}
