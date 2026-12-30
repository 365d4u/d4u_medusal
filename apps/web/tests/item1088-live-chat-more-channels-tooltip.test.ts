import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { beforeEach, describe, it } from 'node:test'
import { fileURLToPath } from 'node:url'
import {
  LIVE_CHAT_MORE_CHANNELS_TOOLTIP_DELAY_MS,
  LIVE_CHAT_MORE_CHANNELS_TOOLTIP_DURATION_MS,
  LIVE_CHAT_MORE_CHANNELS_TOOLTIP_EXIT_MS,
  LIVE_CHAT_MORE_CHANNELS_TOOLTIP_PREVIEW_PARAM,
  LIVE_CHAT_MORE_CHANNELS_TOOLTIP_SCROLL_THRESHOLD_PX,
  LIVE_CHAT_MORE_CHANNELS_TOOLTIP_STORAGE_KEY,
  getInMemoryMoreChannelsTooltipSeen,
  hasPreviewMoreChannelsTooltipParam,
  hasSeenMoreChannelsTooltip,
  markMoreChannelsTooltipSeen,
  resetMoreChannelsTooltipMemoryState,
  shouldDismissMoreChannelsTooltipOnScroll,
  shouldTriggerMoreChannelsTooltip,
} from '../src/lib/live-chat/more-channels-tooltip.ts'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const WEB_ROOT = path.resolve(__dirname, '..')
const SRC_ROOT = path.resolve(WEB_ROOT, 'src')

describe('Item 1088 Unit: Live Chat More-Channels Tooltip Helpers & Guards', () => {
  beforeEach(() => {
    resetMoreChannelsTooltipMemoryState()
  })

  it('enforces exact timing, scroll threshold, preview param, and storage key constants', () => {
    assert.equal(
      LIVE_CHAT_MORE_CHANNELS_TOOLTIP_STORAGE_KEY,
      'd4u_live_chat_more_channels_tooltip_seen'
    )
    assert.equal(
      LIVE_CHAT_MORE_CHANNELS_TOOLTIP_PREVIEW_PARAM,
      'preview_more_channels_tip'
    )
    assert.equal(LIVE_CHAT_MORE_CHANNELS_TOOLTIP_DELAY_MS, 800)
    assert.equal(LIVE_CHAT_MORE_CHANNELS_TOOLTIP_DURATION_MS, 5000)
    assert.equal(LIVE_CHAT_MORE_CHANNELS_TOOLTIP_EXIT_MS, 220)
    assert.equal(LIVE_CHAT_MORE_CHANNELS_TOOLTIP_SCROLL_THRESHOLD_PX, 40)
  })

  it('reads/writes sessionStorage for once-per-session dedup and falls back to in-memory state when storage throws or is absent', () => {
    const store = new Map<string, string>()
    const mockStorage = {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => {
        store.set(k, v)
      },
    }

    assert.equal(hasSeenMoreChannelsTooltip(mockStorage), false)
    assert.equal(getInMemoryMoreChannelsTooltipSeen(), false)

    markMoreChannelsTooltipSeen(mockStorage)
    assert.equal(hasSeenMoreChannelsTooltip(mockStorage), true)
    assert.equal(
      store.get(LIVE_CHAT_MORE_CHANNELS_TOOLTIP_STORAGE_KEY),
      '1'
    )
    assert.equal(getInMemoryMoreChannelsTooltipSeen(), true)

    // In-memory fallback when sessionStorage throws SecurityError / QuotaExceededError
    resetMoreChannelsTooltipMemoryState()
    const brokenStorage = {
      getItem: () => {
        throw new Error('SecurityError')
      },
      setItem: () => {
        throw new Error('QuotaExceededError')
      },
    }

    assert.equal(hasSeenMoreChannelsTooltip(brokenStorage), false)
    assert.doesNotThrow(() => markMoreChannelsTooltipSeen(brokenStorage))
    assert.equal(hasSeenMoreChannelsTooltip(brokenStorage), true)
    assert.equal(hasSeenMoreChannelsTooltip(null), true)
  })

  it('recognizes ?preview_more_channels_tip=1 strictly for QA/review preview override', () => {
    assert.equal(
      hasPreviewMoreChannelsTooltipParam('?preview_more_channels_tip=1'),
      true
    )
    assert.equal(
      hasPreviewMoreChannelsTooltipParam(
        '?foo=bar&preview_more_channels_tip=1&baz=2'
      ),
      true
    )
    assert.equal(
      hasPreviewMoreChannelsTooltipParam('?preview_more_channels_tip=0'),
      false
    )
    assert.equal(
      hasPreviewMoreChannelsTooltipParam('?preview_more_channels_tip=true'),
      false
    )
    assert.equal(hasPreviewMoreChannelsTooltipParam(''), false)
    assert.equal(hasPreviewMoreChannelsTooltipParam(null), false)
    assert.equal(hasPreviewMoreChannelsTooltipParam(undefined), false)
  })

  it('triggers only when Live Chat is visible, three-dots menu is closed, and not seen (unless preview=true)', () => {
    assert.equal(
      shouldTriggerMoreChannelsTooltip({
        chatVisible: true,
        menuOpen: false,
        seen: false,
      }),
      true
    )

    // Suppressed when chat is hidden or menu is already open
    assert.equal(
      shouldTriggerMoreChannelsTooltip({
        chatVisible: false,
        menuOpen: false,
        seen: false,
        preview: true,
      }),
      false
    )
    assert.equal(
      shouldTriggerMoreChannelsTooltip({
        chatVisible: true,
        menuOpen: true,
        seen: false,
        preview: true,
      }),
      false
    )

    // Suppressed when already seen in session, unless preview=true
    assert.equal(
      shouldTriggerMoreChannelsTooltip({
        chatVisible: true,
        menuOpen: false,
        seen: true,
        preview: false,
      }),
      false
    )
    assert.equal(
      shouldTriggerMoreChannelsTooltip({
        chatVisible: true,
        menuOpen: false,
        seen: true,
        preview: true,
      }),
      true
    )

    // Suppressed when already dismissed during the current open view
    assert.equal(
      shouldTriggerMoreChannelsTooltip({
        chatVisible: true,
        menuOpen: false,
        seen: false,
        preview: true,
        dismissedInCurrentView: true,
      }),
      false
    )
  })

  it('dismisses on message list scroll strictly beyond 40px in either direction', () => {
    // Scrolling down from top
    assert.equal(shouldDismissMoreChannelsTooltipOnScroll(0, 0), false)
    assert.equal(shouldDismissMoreChannelsTooltipOnScroll(0, 40), false)
    assert.equal(shouldDismissMoreChannelsTooltipOnScroll(0, 41), true)

    // Scrolling up from bottom (typical chat history reading)
    assert.equal(shouldDismissMoreChannelsTooltipOnScroll(600, 560), false)
    assert.equal(shouldDismissMoreChannelsTooltipOnScroll(600, 559), true)

    // Invalid numbers fail safe
    assert.equal(shouldDismissMoreChannelsTooltipOnScroll(Number.NaN, 100), false)
    assert.equal(shouldDismissMoreChannelsTooltipOnScroll(0, Number.POSITIVE_INFINITY), false)
  })

  it('enforces obsidian luxury styling (zero backdrop-blur), exact copy, upward arrow, progress bar, click-to-open-menu, and composer/scroll dismissal in OmniLiveChat.tsx', () => {
    const src = readFileSync(
      path.join(SRC_ROOT, 'components/live-chat/OmniLiveChat.tsx'),
      'utf8'
    )

    // Copy and key testids
    assert.ok(src.includes('Other Ways to Reach Us'))
    assert.ok(src.includes('WhatsApp, SMS, Call &amp; Alerts'))
    assert.ok(src.includes('data-testid="live-chat-more-channels-tooltip-container"'))
    assert.ok(src.includes('data-testid="live-chat-more-channels-tooltip"'))
    assert.ok(src.includes('data-testid="live-chat-more-channels-tooltip-progress"'))
    assert.ok(src.includes('data-testid="live-chat-more-channels-tooltip-arrow"'))

    // Solid #0B0B0B + #2C2720 border + zero backdrop-blur on tooltip markup
    const tooltipBlock = src.match(
      /data-testid="live-chat-more-channels-tooltip-container"[\s\S]*?data-testid="live-chat-more-channels-tooltip-arrow"[\s\S]*?\/>/
    )
    assert.ok(tooltipBlock, 'More-channels tooltip block must exist in OmniLiveChat.tsx')
    assert.ok(tooltipBlock[0].includes('bg-[#0B0B0B]'))
    assert.ok(tooltipBlock[0].includes('border-[#2C2720]'))
    assert.ok(tooltipBlock[0].includes('rounded-2xl'))
    assert.ok(tooltipBlock[0].includes('shadow-[0_12px_32px_rgba(0,0,0,0.22)]'))
    assert.ok(tooltipBlock[0].includes('border-t border-l border-[#2C2720] bg-[#0B0B0B]'))
    assert.equal(
      /backdrop-blur|backdrop-filter/i.test(tooltipBlock[0]),
      false,
      'Tooltip must have zero backdrop-blur / backdrop-filter'
    )

    // Click tooltip opens three-dots menu directly
    assert.ok(
      src.includes('handleMoreChannelsTooltipClick') &&
        src.includes('setShowExternalChannels(true)')
    )

    // Composer focus/typing and chat list scroll wired to early dismissal
    assert.ok(src.includes('onFocus={() => onComposerInteract?.()}'))
    assert.ok(src.includes('onComposerInteract={handleComposerInteract}'))
    assert.ok(src.includes('shouldDismissMoreChannelsTooltipOnScroll'))
  })
})
