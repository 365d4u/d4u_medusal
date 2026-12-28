export * from './types.ts'
export * from './attribution.ts'
export * from './adapters.ts'
export * from './dispatcher.ts'
export * from './events.ts'
export {
  classifyCardFrameFailure,
  classifySessionInitFailureCode,
  incrementPaymentAttemptBucket,
  mapValidationFieldToFailureCode,
  normalizePaymentType,
  peekPaymentAttemptBucket,
  resetPaymentAnalyticsForTests,
  resolveAttemptBucket,
  resolveCardOrderSource,
  resolveCardViewState,
  safeTrackCustomDepositStart,
  safeTrackPaymentAttemptFailed,
  safeTrackPaymentCardViewed,
  safeTrackPaymentMethodSelected,
  safeTrackPaymentSubmit,
} from './payment-analytics.ts'
export * from './navigation.ts'
export * from './rules-engine.ts'
export * from './behavior.ts'
export {
  ALLOWED_GA4_PAGE_TYPES,
  GA4_ALLOWED_QUERY_PARAMS,
  GA4_CSP_ALLOWLIST,
  GA4_REDACTED_ACCOUNT_ORDER_PATH,
  GA4_REDACTED_CUSTOM_ORDER_PATH,
  GA4_REDACTED_ORDER_PAY_PATH,
  GA4_REDACTED_PAYIT_PATH,
  GA4_REDACTED_PAY_PATH,
  GA4_REDACTED_SHARE_COLLECTION_PATH,
  GA4_SCRIPT_ORIGIN,
  centsToGa4Amount,
  dispatchGa4RuleEvent,
  isValidGa4MeasurementId,
  mapWebEventToGa4,
  resetGa4RuntimeForTests,
  resolveSafeGa4PageTitle,
  sanitizeGa4PageLocation,
  sanitizeGa4Referrer,
  sanitizeGa4Text,
  sanitizeSafePaymentCardRef,
  type Ga4EcommerceItem,
  type Ga4MappedEvent,
  type Ga4RuleEventInput,
  type Ga4RuntimeOverrides,
  type GtagFunction,
} from './ga4.ts'
export {
  ALLOWED_PUBLIC_CLARITY_PAGE_TYPES,
  CLARITY_CSP_ALLOWLIST,
  CLARITY_SCRIPT_ORIGIN,
  buildClarityCommands,
  enforcePrivacyNavigationBoundary,
  hasSensitiveQueryParams,
  hasSensitiveReferrer,
  installPrivacyNavigationBoundaryGuard,
  isClarityActiveInDocument,
  isClaritySensitiveContext,
  isClaritySensitiveEvent,
  isSensitiveNavigationTarget,
  isSensitivePrivacyRoute,
  isSensitiveQueryValue,
  isValidClarityProjectId,
  navigateRespectingPrivacyBoundary,
  resetClarityRuntimeForTests,
  stopClaritySession,
  willTriggerHardPrivacyNavigation,
  type ClarityBrowserWindow,
  type ClarityCommands,
  type ClarityFunction,
  type ClarityRuntimeOverrides,
} from './clarity.ts'
import { trackConfirmedPurchases as trackMetaConfirmedPurchases } from './meta-pixel.ts'
import { trackGoogleAdsConfirmedPurchases } from './google-ads.ts'
import { trackPinterestConfirmedPurchases } from './pinterest.ts'
import { trackTikTokConfirmedPurchases } from './tiktok.ts'

export {
  ISOLATED_PURCHASE_ACK_TIMEOUT_MS,
  dispatchMetaRuleEvent,
  resetMetaPixelStateForTests,
} from './meta-pixel.ts'

/**
 * Fans out confirmed backend-issued receipt purchase signals across Meta Pixel
 * (including isolated `/tracking/meta-payment` iframe when `isolated === true`)
 * and non-isolated browser ad adapters (Pinterest, Google Ads, TikTok) sharing
 * the exact deterministic receipt `event_id` for browser/server deduplication.
 */
export function trackConfirmedPurchases(
  raw: unknown,
  isolated = false,
  options?: { ackTimeoutMs?: number }
): void {
  if (!isolated) {
    trackPinterestConfirmedPurchases(raw, false)
    trackGoogleAdsConfirmedPurchases(raw, false)
    trackTikTokConfirmedPurchases(raw, false)
  }
  trackMetaConfirmedPurchases(raw, isolated, options)
}
export {
  EMPTY_STORE_TRACKING_PUBLIC_CONFIG,
  TRACKING_CONFIG_REVALIDATE_SECONDS,
  TRACKING_CONFIG_REVALIDATE_TAG,
  createEmptyStoreTrackingPublicConfig,
  fetchStoreTrackingConfig,
  getRuntimeTrackingConfig,
  handleStoreTrackingConfigGet,
  resetRuntimeTrackingConfigForTests,
  resolveRuntimeChannelState,
  sanitizeSiteVerifications,
  sanitizeStoreTrackingPublicConfig,
  setRuntimeTrackingConfig,
  subscribeRuntimeTrackingConfig,
  type FetchStoreTrackingConfigOptions,
} from './runtime-config.ts'
export {
  PINTEREST_CSP_ALLOWLIST,
  PINTEREST_SCRIPT_URL,
  dispatchPinterestRuleEvent,
  isPinterestBlockedRoute,
  isValidPinterestTagId,
  mapWebEventToPinterest,
  resetPinterestRuntimeForTests,
  resolvePinterestConfig,
  trackPinterestConfirmedPurchases,
  type PinterestAdapterConfig,
  type PinterestBrowserWindow,
  type PinterestLineItem,
  type PinterestMappedEvent,
  type PinterestRuntimeOverrides,
  type PintrkFunction,
} from './pinterest.ts'
export {
  GOOGLE_ADS_CSP_ALLOWLIST,
  isGoogleAdsBlockedRoute,
  isValidGoogleAdsConversionId,
  mapWebEventToGoogleAds,
  resetGoogleAdsRuntimeForTests,
  resolveGoogleAdsConfig,
  trackGoogleAdsConfirmedPurchases,
  type GoogleAdsAdapterConfig,
  type GoogleAdsBrowserWindow,
  type GoogleAdsLabelKey,
  type GoogleAdsMappedConversion,
  type GoogleAdsRuntimeOverrides,
} from './google-ads.ts'
export {
  TIKTOK_CSP_ALLOWLIST,
  TIKTOK_SCRIPT_ORIGIN,
  isTikTokBlockedRoute,
  isValidTikTokPixelId,
  mapWebEventToTikTok,
  resetTikTokRuntimeForTests,
  resolveTikTokConfig,
  trackTikTokConfirmedPurchases,
  type TikTokAdapterConfig,
  type TikTokBrowserWindow,
  type TikTokMappedEvent,
  type TikTokQueue,
  type TikTokRuntimeOverrides,
} from './tiktok.ts'
export {
  GTM_CSP_ALLOWLIST,
  GTM_SCRIPT_ORIGIN,
  isGtmRestrictedBlockedPath,
  isValidGtmContainerId,
  resetGtmRestrictedRuntimeForTests,
  resolveGtmRestrictedConfig,
  type GtmBrowserWindow,
  type GtmRestrictedAdapterConfig,
  type GtmRestrictedRuntimeOverrides,
} from './gtm-restricted.ts'
