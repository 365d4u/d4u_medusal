/**
 * Strict BFF proxy path allowlist & SSRF / path-traversal guard.
 * Every segment passed to `/api/admin/[...path]` must pass this validator before
 * constructing the upstream `${MEDUSA_BACKEND_URL}/admin/...` URL.
 */

export const ALLOWED_ADMIN_PROXY_PREFIXES = [
  'custom-orders',
  'order-progress-links',
  'order-progress-queue',
  'order-media',
  'short-links',
  'payment-cards',
  'order-center',
  'orders',
  'fulfillments',
  'payments',
  'order-management',
  'legacy-orders',
  'invoices',
  'payment-bills',
  'shipping-fee-bills',
  'payment-reconciliation',
  'customers',
  'sms-consent-submissions',
  'customer-tools',
  'customer-profiles',
  'unified-orders',
  'products',
  'product-categories',
  'product-options',
  'product-tags',
  'inventory-items',
  'stock-locations',
  'r2-video-upload',
  'r2-media-upload',
  'staff-access',
  'staff',
  'users',
  'stores',
  'regions',
  'currencies',
  'sales-channels',
  'store-management',
  'tracking',
  'email-management',
  'comms',
  'promotions',
  'price-lists',
] as const

export type ProxyPathValidationResult =
  | { ok: true; adminPath: string; prefix: string }
  | { ok: false; status: number; code: string; message: string; allow?: string }

const CONTROL_OR_SPACE_RE = /[\s\x00-\x1f\x7f\\]/
const ENCODED_TRAVERSAL_RE = /%(?:2e|2f|5c|0[0-9a-f]|1[0-9a-f]|7f)/i
const PROTOCOL_LIKE_RE = /^[a-z][a-z0-9+.-]*:/i
const SELF_SERVE_BILL_KEY_RE = /^self_serve_deposit:co_[A-Za-z0-9_-]{1,125}$/
const CUSTOMER_NO_SEGMENT_RE = /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/
const CUSTOMER_IDENTITY_ID_RE = /^CID_[0-9A-F]{32}$/
const STANDARD_CHECKOUT_REF_RE = /^[1-9]\d{0,15}$/
const UNIFIED_ORDER_ID_SEGMENT_RE = /^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/
const STAGE_MEDIA_ID_SEGMENT_RE = /^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/
const PROGRESS_NOTICE_DELIVERY_ID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const PRODUCT_ID_SEGMENT_RE = /^prod_[\w-]{1,80}$/
const PRODUCT_OPTION_ID_SEGMENT_RE = /^opt_[\w-]{1,80}$/
const PRODUCT_STATUS_PATH_RE = /^\/admin\/products\/prod_[\w-]{1,80}\/status$/
const PRODUCT_OPTION_SUGGESTIONS_PATH = '/admin/products/option-suggestions'
const PRODUCT_OPTION_SYNC_PATH_RE = /^\/admin\/products\/prod_[\w-]{1,80}\/options\/opt_[\w-]{1,80}\/sync$/
const PRODUCT_OPTION_GOVERNANCE_PATH = '/admin/products/option-governance'
const PRODUCT_OPTION_GOVERNANCE_PRODUCTS_PATH = '/admin/products/option-governance/products'
const PRODUCT_OPTION_GOVERNANCE_LIBRARY_PATH = '/admin/products/option-governance/library'
const PRODUCT_OPTION_GOVERNANCE_MERGE_PREVIEW_PATH = '/admin/products/option-governance/merge/preview'
const PRODUCT_OPTION_GOVERNANCE_MERGE_APPLY_PATH = '/admin/products/option-governance/merge/apply'
const SHORT_LINK_NAMESPACE_RE = /^(?:p|pay|g)$/
const SHORT_LINK_CODE_RE = /^[a-zA-Z0-9][a-zA-Z0-9_-]{2,31}$/
const ORDER_PROGRESS_ID_RE = /^[A-Za-z0-9_-]{1,80}$/
const ORDER_PROGRESS_QUEUE_ORDER_ID_RE = /^[A-Za-z0-9_-]{1,128}$/
const TRACKING_CHANNEL_SEGMENT_RE =
  /^(?:ga4|google_ads|meta|pinterest|tiktok|clarity|gtm_restricted|site_verifications)$/
const TRACKING_TEST_EVENT_CHANNEL_RE = /^(?:meta|pinterest|ga4)$/
const TRACKING_EVENT_ID_SEGMENT_RE = /^[A-Za-z0-9_.:-]{1,128}$/
const COMMS_CHANNEL_SEGMENT_RE = /^(?:email|sms)$/
const COMMS_TEMPLATE_KEY_SEGMENT_RE = /^[a-z][a-z0-9_]{0,63}$/
const COMMS_CONFIG_KEY_SEGMENT_RE = /^(?:sms_channel|internal_recipients)$/
const COMMS_UUID_SEGMENT_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const COMMS_E164_SEGMENT_RE = /^\+[1-9]\d{6,14}$/

export type ProxyMethodValidationResult =
  | { ok: true }
  | { ok: false; status: 405; code: 'METHOD_NOT_ALLOWED'; allow: string; message: string }

export function validateAdminProxySegments(
  segments: readonly string[] | undefined | null,
  method?: string
): ProxyPathValidationResult {
  if (!Array.isArray(segments) || segments.length === 0) {
    return {
      ok: false,
      status: 400,
      code: 'INVALID_PROXY_PATH',
      message: 'Missing admin API path.',
    }
  }

  const normalized: string[] = []
  for (const rawSeg of segments) {
    if (typeof rawSeg !== 'string') {
      return {
        ok: false,
        status: 400,
        code: 'INVALID_PROXY_PATH',
        message: 'Invalid path segment.',
      }
    }
    const seg = rawSeg.trim()
    if (!seg) {
      return {
        ok: false,
        status: 400,
        code: 'INVALID_PROXY_PATH',
        message: 'Empty path segment is not allowed.',
      }
    }
    const isAllowedDepositBillKey =
      normalized.length === 1 &&
      normalized[0] === 'payment-bills' &&
      SELF_SERVE_BILL_KEY_RE.test(seg)
    if (
      seg === '.' ||
      seg === '..' ||
      seg.includes('/') ||
      seg.includes('..') ||
      seg.includes('?') ||
      seg.includes('#') ||
      seg.includes('@') ||
      CONTROL_OR_SPACE_RE.test(seg) ||
      ENCODED_TRAVERSAL_RE.test(seg) ||
      (!isAllowedDepositBillKey && PROTOCOL_LIKE_RE.test(seg))
    ) {
      return {
        ok: false,
        status: 400,
        code: 'PATH_TRAVERSAL_BLOCKED',
        message: 'Unsafe path segment rejected by BFF security guard.',
      }
    }
    normalized.push(seg)
  }

  const prefix = normalized[0]
  if (!(ALLOWED_ADMIN_PROXY_PREFIXES as readonly string[]).includes(prefix)) {
    return {
      ok: false,
      status: 403,
      code: 'PROXY_PREFIX_FORBIDDEN',
      message: `Upstream admin prefix "${prefix}" is not allowlisted.`,
    }
  }

  if (prefix === 'products') {
    const isStatusRoute = normalized.some(seg => seg.toLowerCase() === 'status')
    if (isStatusRoute) {
      if (
        normalized.length !== 3 ||
        normalized[2] !== 'status' ||
        !PRODUCT_ID_SEGMENT_RE.test(normalized[1])
      ) {
        return {
          ok: false,
          status: 403,
          code: 'PROXY_PREFIX_FORBIDDEN',
          message: 'Only POST products/:id/status is allowlisted.',
        }
      }
      if (method !== undefined && method.trim().toUpperCase() !== 'POST') {
        return {
          ok: false,
          status: 405,
          code: 'METHOD_NOT_ALLOWED',
          message: 'Only POST products/:id/status is allowlisted.',
          allow: 'POST',
        }
      }
    }

    const isOptionSuggestionsRoute = normalized.some(
      seg => seg.toLowerCase() === 'option-suggestions'
    )
    if (isOptionSuggestionsRoute) {
      if (normalized.length !== 2 || normalized[1] !== 'option-suggestions') {
        return {
          ok: false,
          status: 403,
          code: 'PROXY_PREFIX_FORBIDDEN',
          message: 'Only GET products/option-suggestions is allowlisted.',
        }
      }
      if (method !== undefined && method.trim().toUpperCase() !== 'GET') {
        return {
          ok: false,
          status: 405,
          code: 'METHOD_NOT_ALLOWED',
          message: 'Only GET products/option-suggestions is allowlisted.',
          allow: 'GET',
        }
      }
    }

    const isOptionSyncRoute =
      normalized.length >= 4 &&
      normalized[2]?.toLowerCase() === 'options' &&
      normalized.some(seg => seg.toLowerCase() === 'sync')
    if (isOptionSyncRoute) {
      if (
        normalized.length !== 5 ||
        normalized[2] !== 'options' ||
        normalized[4] !== 'sync' ||
        !PRODUCT_ID_SEGMENT_RE.test(normalized[1]) ||
        !PRODUCT_OPTION_ID_SEGMENT_RE.test(normalized[3])
      ) {
        return {
          ok: false,
          status: 403,
          code: 'PROXY_PREFIX_FORBIDDEN',
          message: 'Only POST products/:id/options/:optionId/sync is allowlisted.',
        }
      }
      if (method !== undefined && method.trim().toUpperCase() !== 'POST') {
        return {
          ok: false,
          status: 405,
          code: 'METHOD_NOT_ALLOWED',
          message: 'Only POST products/:id/options/:optionId/sync is allowlisted.',
          allow: 'POST',
        }
      }
    }

    const isOptionGovernanceRoute = normalized.some(
      seg => seg.toLowerCase() === 'option-governance'
    )
    if (isOptionGovernanceRoute) {
      const isOverview = normalized.length === 2 && normalized[1] === 'option-governance'
      const isProducts =
        normalized.length === 3 &&
        normalized[1] === 'option-governance' &&
        normalized[2] === 'products'
      const isLibrary =
        normalized.length === 3 &&
        normalized[1] === 'option-governance' &&
        normalized[2] === 'library'
      const isMergeAction =
        normalized.length === 4 &&
        normalized[1] === 'option-governance' &&
        normalized[2] === 'merge' &&
        (normalized[3] === 'preview' || normalized[3] === 'apply')

      if (!isOverview && !isProducts && !isLibrary && !isMergeAction) {
        return {
          ok: false,
          status: 403,
          code: 'PROXY_PREFIX_FORBIDDEN',
          message:
            'Only option-governance overview, products, library, and merge preview/apply endpoints are allowlisted.',
        }
      }
      if (method !== undefined) {
        const upper = method.trim().toUpperCase()
        if ((isOverview || isProducts) && upper !== 'GET') {
          return {
            ok: false,
            status: 405,
            code: 'METHOD_NOT_ALLOWED',
            message: 'Only GET is allowlisted for this option-governance endpoint.',
            allow: 'GET',
          }
        }
        if (isLibrary && upper !== 'PUT') {
          return {
            ok: false,
            status: 405,
            code: 'METHOD_NOT_ALLOWED',
            message: 'Only PUT is allowlisted for option-governance/library.',
            allow: 'PUT',
          }
        }
        if (isMergeAction && upper !== 'POST') {
          return {
            ok: false,
            status: 405,
            code: 'METHOD_NOT_ALLOWED',
            message: 'Only POST is allowlisted for option-governance merge actions.',
            allow: 'POST',
          }
        }
      }
    }
  }

  if (prefix === 'r2-media-upload') {
    const action = normalized[1]
    if (normalized.length !== 2 || (action !== 'prepare' && action !== 'complete')) {
      return {
        ok: false,
        status: 403,
        code: 'PROXY_PREFIX_FORBIDDEN',
        message: 'Only POST r2-media-upload/prepare and r2-media-upload/complete are allowlisted.',
      }
    }
  }

  if (prefix === 'r2-video-upload' && normalized.length !== 1) {
    return {
      ok: false,
      status: 403,
      code: 'PROXY_PREFIX_FORBIDDEN',
      message: 'Only exact POST r2-video-upload is allowlisted.',
    }
  }

  if (prefix === 'sms-consent-submissions' && normalized.length !== 1) {
    return { ok: false, status: 403, code: 'FORBIDDEN_PATH', message: 'Only the SMS consent list is available.' }
  }
  if (prefix === 'customer-tools') {
    const action = normalized[1]
    if (normalized.length !== 2 || (action !== 'search' && action !== 'preview-codes')) {
      return {
        ok: false,
        status: 403,
        code: 'PROXY_PREFIX_FORBIDDEN',
        message: 'Only GET customer-tools/search and POST customer-tools/preview-codes are allowlisted.',
      }
    }
  }

  if (prefix === 'order-progress-links') {
    const isRoot = normalized.length === 1
    const isOrders = normalized.length === 2 && normalized[1] === 'orders'
    const isCustomerSearch =
      normalized.length === 3 &&
      normalized[1] === 'customers' &&
      normalized[2] === 'search'
    const isRevoke =
      normalized.length === 3 &&
      normalized[2] === 'revoke' &&
      ORDER_PROGRESS_ID_RE.test(normalized[1])
    if (!isRoot && !isOrders && !isCustomerSearch && !isRevoke) {
      return {
        ok: false,
        status: 403,
        code: 'PROXY_PREFIX_FORBIDDEN',
        message:
          'Only order-progress-links, order-progress-links/orders, order-progress-links/customers/search, and order-progress-links/:id/revoke are allowlisted.',
      }
    }
    if (method !== undefined) {
      const upper = method.trim().toUpperCase()
      if ((isOrders || isCustomerSearch) && upper !== 'GET') {
        return {
          ok: false,
          status: 405,
          code: 'METHOD_NOT_ALLOWED',
          message: 'Only GET is allowed for this order-progress-links endpoint.',
          allow: 'GET',
        }
      }
      if (isRoot && upper !== 'GET' && upper !== 'POST') {
        return {
          ok: false,
          status: 405,
          code: 'METHOD_NOT_ALLOWED',
          message: 'Only GET or POST is allowed for order-progress-links.',
          allow: 'GET, POST',
        }
      }
      if (isRevoke && upper !== 'POST') {
        return {
          ok: false,
          status: 405,
          code: 'METHOD_NOT_ALLOWED',
          message: 'Only POST is allowed for order-progress-links/:id/revoke.',
          allow: 'POST',
        }
      }
    }
  }

  if (prefix === 'order-progress-queue') {
    const isRoot = normalized.length === 1
    const isDismiss =
      normalized.length === 3 &&
      normalized[2] === 'dismiss' &&
      ORDER_PROGRESS_QUEUE_ORDER_ID_RE.test(normalized[1])
    if (!isRoot && !isDismiss) {
      return {
        ok: false,
        status: 403,
        code: 'PROXY_PREFIX_FORBIDDEN',
        message:
          'Only GET order-progress-queue and POST order-progress-queue/:orderId/dismiss are allowlisted.',
      }
    }
    if (method !== undefined) {
      const upper = method.trim().toUpperCase()
      if (isRoot && upper !== 'GET') {
        return {
          ok: false,
          status: 405,
          code: 'METHOD_NOT_ALLOWED',
          message: 'Only GET is allowed for order-progress-queue.',
          allow: 'GET',
        }
      }
      if (isDismiss && upper !== 'POST') {
        return {
          ok: false,
          status: 405,
          code: 'METHOD_NOT_ALLOWED',
          message: 'Only POST is allowed for order-progress-queue/:orderId/dismiss.',
          allow: 'POST',
        }
      }
    }
  }

  if (prefix === 'short-links') {
    const isRoot = normalized.length === 1
    const isRevoke =
      normalized.length === 4 &&
      SHORT_LINK_NAMESPACE_RE.test(normalized[1]) &&
      SHORT_LINK_CODE_RE.test(normalized[2]) &&
      normalized[3] === 'revoke'
    if (!isRoot && !isRevoke) {
      return {
        ok: false,
        status: 403,
        code: 'PROXY_PREFIX_FORBIDDEN',
        message:
          'Only GET/POST short-links and POST short-links/:namespace/:code/revoke are allowlisted.',
      }
    }
    if (method !== undefined) {
      const upper = method.trim().toUpperCase()
      if (isRoot && upper !== 'GET' && upper !== 'POST') {
        return {
          ok: false,
          status: 405,
          code: 'METHOD_NOT_ALLOWED',
          message: 'Only GET or POST is allowed for short-links.',
          allow: 'GET, POST',
        }
      }
      if (isRevoke && upper !== 'POST') {
        return {
          ok: false,
          status: 405,
          code: 'METHOD_NOT_ALLOWED',
          message: 'Only POST is allowed for short-links/:namespace/:code/revoke.',
          allow: 'POST',
        }
      }
    }
  }

  if (prefix === 'customer-profiles') {
    const len = normalized.length
    const isListOrCreate = len === 1
    const isMerge = len === 2 && normalized[1] === 'merge'
    const isMergePreview = len === 3 && normalized[1] === 'merge' && normalized[2] === 'preview'
    const isValidCustomerNo =
      len >= 2 &&
      normalized[1] !== 'merge' &&
      normalized[1] !== 'identities' &&
      CUSTOMER_NO_SEGMENT_RE.test(normalized[1])
    const isDetailOrUpdate = len === 2 && isValidCustomerNo
    const isAddIdentity = len === 3 && isValidCustomerNo && normalized[2] === 'identities'
    const isRevokeIdentity =
      len === 5 &&
      isValidCustomerNo &&
      normalized[2] === 'identities' &&
      CUSTOMER_IDENTITY_ID_RE.test(normalized[3]) &&
      normalized[4] === 'revoke'

    if (
      !isListOrCreate &&
      !isMerge &&
      !isMergePreview &&
      !isDetailOrUpdate &&
      !isAddIdentity &&
      !isRevokeIdentity
    ) {
      return {
        ok: false,
        status: 403,
        code: 'PROXY_PREFIX_FORBIDDEN',
        message:
          'Only GET/POST customer-profiles, GET/PATCH customer-profiles/:customerNo, POST customer-profiles/:customerNo/identities, POST customer-profiles/:customerNo/identities/:id/revoke, POST customer-profiles/merge/preview, and POST customer-profiles/merge are allowlisted.',
      }
    }
  }

  if (prefix === 'payment-bills' && normalized[1] === 'standard_checkout') {
    if (normalized.length !== 3 || !STANDARD_CHECKOUT_REF_RE.test(normalized[2])) {
      return {
        ok: false,
        status: 403,
        code: 'PROXY_PREFIX_FORBIDDEN',
        message:
          'Only GET payment-bills/standard_checkout/:ref with a valid numeric reference is allowlisted.',
      }
    }
  }

  if (prefix === 'unified-orders') {
    const len = normalized.length
    const isListOrCreate = len === 1
    const isProductSearch = len === 2 && normalized[1] === 'products'
    const isPaymentLinkClaim =
      len === 3 && normalized[1] === 'payment-links' && normalized[2] === 'claim'
    const isValidOrderId =
      len >= 2 &&
      normalized[1] !== 'pricing' &&
      normalized[1] !== 'milestones' &&
      normalized[1] !== 'payment-links' &&
      normalized[1] !== 'products' &&
      normalized[1] !== 'manual-refunds' &&
      normalized[1] !== 'stage-media' &&
      normalized[1] !== 'progress-notices' &&
      normalized[1] !== 'progress-notice-emails' &&
      UNIFIED_ORDER_ID_SEGMENT_RE.test(normalized[1])
    const isDetail = len === 2 && isValidOrderId
    const isPricing = len === 3 && isValidOrderId && normalized[2] === 'pricing'
    const isMilestones = len === 3 && isValidOrderId && normalized[2] === 'milestones'
    const isManualRefunds = len === 3 && isValidOrderId && normalized[2] === 'manual-refunds'
    const isProgressNotices = len === 3 && isValidOrderId && normalized[2] === 'progress-notices'
    const isProgressNoticeRetry =
      len === 5 &&
      isValidOrderId &&
      normalized[2] === 'progress-notices' &&
      PROGRESS_NOTICE_DELIVERY_ID_RE.test(normalized[3]) &&
      normalized[4] === 'retry'
    const isProgressNoticeLink =
      len === 5 &&
      isValidOrderId &&
      normalized[2] === 'progress-notices' &&
      PROGRESS_NOTICE_DELIVERY_ID_RE.test(normalized[3]) &&
      normalized[4] === 'notice-link'
    const isProgressNoticeBatchPreview =
      len === 4 &&
      normalized[1] === 'progress-notices' &&
      normalized[2] === 'batch' &&
      normalized[3] === 'preview'
    const isProgressNoticeBatchCreate =
      len === 3 && normalized[1] === 'progress-notices' && normalized[2] === 'batch'
    const isProgressNoticeBatchStatus =
      len === 4 &&
      normalized[1] === 'progress-notices' &&
      normalized[2] === 'batches' &&
      PROGRESS_NOTICE_DELIVERY_ID_RE.test(normalized[3])
    const isProgressNoticeBatchLink =
      len === 5 &&
      normalized[1] === 'progress-notices' &&
      normalized[2] === 'batches' &&
      PROGRESS_NOTICE_DELIVERY_ID_RE.test(normalized[3]) &&
      normalized[4] === 'notice-link'
    const isProgressNoticeEmailRetry =
      len === 4 &&
      normalized[1] === 'progress-notice-emails' &&
      PROGRESS_NOTICE_DELIVERY_ID_RE.test(normalized[2]) &&
      normalized[3] === 'retry'
    const isStageMediaCommit = len === 3 && isValidOrderId && normalized[2] === 'stage-media'
    const isStageMediaVersions =
      len === 4 &&
      isValidOrderId &&
      normalized[2] === 'stage-media' &&
      normalized[3] === 'versions'
    const isStageMediaVersionVisibility =
      len === 5 &&
      isValidOrderId &&
      normalized[2] === 'stage-media' &&
      normalized[3] === 'versions' &&
      normalized[4] === 'visibility'
    const isStageMediaPresign =
      len === 4 &&
      isValidOrderId &&
      normalized[2] === 'stage-media' &&
      normalized[3] === 'presign'
    const isStageMediaItem =
      len === 4 &&
      isValidOrderId &&
      normalized[2] === 'stage-media' &&
      normalized[3] !== 'versions' &&
      normalized[3] !== 'presign' &&
      STAGE_MEDIA_ID_SEGMENT_RE.test(normalized[3])

    if (
      !isListOrCreate &&
      !isProductSearch &&
      !isDetail &&
      !isPricing &&
      !isMilestones &&
      !isManualRefunds &&
      !isProgressNotices &&
      !isProgressNoticeRetry &&
      !isProgressNoticeLink &&
      !isProgressNoticeBatchPreview &&
      !isProgressNoticeBatchCreate &&
      !isProgressNoticeBatchStatus &&
      !isProgressNoticeBatchLink &&
      !isProgressNoticeEmailRetry &&
      !isStageMediaCommit &&
      !isStageMediaVersions &&
      !isStageMediaVersionVisibility &&
      !isStageMediaPresign &&
      !isStageMediaItem &&
      !isPaymentLinkClaim
    ) {
      return {
        ok: false,
        status: 403,
        code: 'PROXY_PREFIX_FORBIDDEN',
        message:
          'Only allowlisted unified-orders routes (list/create, products, detail, pricing, milestones, manual-refunds, progress-notices, stage-media, and payment-links/claim) are permitted.',
      }
    }
  }

  if (prefix === 'tracking') {
    const len = normalized.length
    const isOverview = len === 2 && normalized[1] === 'overview'
    const isInquirySummary = len === 2 && normalized[1] === 'inquiry-summary'
    const isEventsList = len === 2 && normalized[1] === 'events'
    const isEventDetail =
      len === 3 && normalized[1] === 'events' && TRACKING_EVENT_ID_SEGMENT_RE.test(normalized[2])
    const isEventReplay =
      len === 4 &&
      normalized[1] === 'events' &&
      TRACKING_EVENT_ID_SEGMENT_RE.test(normalized[2]) &&
      normalized[3] === 'replay'
    const isAttributions = len === 2 && normalized[1] === 'attributions'
    const isDispatch = len === 2 && normalized[1] === 'dispatch'
    const isChannelsList = len === 2 && normalized[1] === 'channels'
    const isChannelUpdate =
      len === 3 && normalized[1] === 'channels' && TRACKING_CHANNEL_SEGMENT_RE.test(normalized[2])
    const isChannelSecret =
      len === 4 &&
      normalized[1] === 'channels' &&
      TRACKING_CHANNEL_SEGMENT_RE.test(normalized[2]) &&
      normalized[3] === 'secret'
    const isChannelTestEvent =
      len === 4 &&
      normalized[1] === 'channels' &&
      TRACKING_TEST_EVENT_CHANNEL_RE.test(normalized[2]) &&
      normalized[3] === 'test-event'
    const isRuleRoute = (len === 2 && ['schema', 'rules', 'audit'].includes(normalized[1])) ||
      (len === 3 && normalized[1] === 'rules' && ['validate', 'preview', 'publish', 'rollback'].includes(normalized[2]))
    const isCatalogFeeds =
      len === 3 &&
      normalized[1] === 'feeds' &&
      (normalized[2] === 'status' ||
        normalized[2] === 'audit' ||
        normalized[2] === 'sample' ||
        normalized[2] === 'refresh')

    if (
      !isOverview &&
      !isInquirySummary &&
      !isEventsList &&
      !isEventDetail &&
      !isEventReplay &&
      !isAttributions &&
      !isDispatch &&
      !isChannelsList &&
      !isChannelUpdate &&
      !isChannelSecret &&
      !isChannelTestEvent &&
      !isRuleRoute &&
      !isCatalogFeeds
    ) {
      return {
        ok: false,
        status: 403,
        code: 'PROXY_PREFIX_FORBIDDEN',
        message: 'Unsupported tracking admin route.',
      }
    }
  }

  if (prefix === 'comms') {
    const len = normalized.length
    const isOverview = len === 2 && normalized[1] === 'overview'
    const isChannelsList = len === 2 && normalized[1] === 'channels'
    const isChannelUpdate =
      len === 3 &&
      normalized[1] === 'channels' &&
      COMMS_CONFIG_KEY_SEGMENT_RE.test(normalized[2])
    const isTemplatesList = len === 2 && normalized[1] === 'templates'
    const isTemplateDetail =
      len === 4 &&
      normalized[1] === 'templates' &&
      COMMS_CHANNEL_SEGMENT_RE.test(normalized[2]) &&
      COMMS_TEMPLATE_KEY_SEGMENT_RE.test(normalized[3])
    const isTemplateAction =
      len === 5 &&
      normalized[1] === 'templates' &&
      COMMS_CHANNEL_SEGMENT_RE.test(normalized[2]) &&
      COMMS_TEMPLATE_KEY_SEGMENT_RE.test(normalized[3]) &&
      (normalized[4] === 'reset' || normalized[4] === 'preview')
    const isTestSend = len === 2 && normalized[1] === 'test-send'
    const isLogsList = len === 2 && normalized[1] === 'logs'
    const isLogRetry =
      len === 4 &&
      normalized[1] === 'logs' &&
      COMMS_UUID_SEGMENT_RE.test(normalized[2]) &&
      normalized[3] === 'retry'
    const isSuppressionsList = len === 2 && normalized[1] === 'sms-suppressions'
    const isSuppressionDelete =
      len === 3 &&
      normalized[1] === 'sms-suppressions' &&
      COMMS_E164_SEGMENT_RE.test(normalized[2])

    if (
      !isOverview &&
      !isChannelsList &&
      !isChannelUpdate &&
      !isTemplatesList &&
      !isTemplateDetail &&
      !isTemplateAction &&
      !isTestSend &&
      !isLogsList &&
      !isLogRetry &&
      !isSuppressionsList &&
      !isSuppressionDelete
    ) {
      return {
        ok: false,
        status: 403,
        code: 'PROXY_PREFIX_FORBIDDEN',
        message: 'Unsupported comms admin route.',
      }
    }
  }

  if (prefix === 'staff') {
    if (normalized.length !== 2 || normalized[1] !== 'audit-logs') {
      return {
        ok: false,
        status: 403,
        code: 'PROXY_PREFIX_FORBIDDEN',
        message: 'Only GET staff/audit-logs is allowlisted.',
      }
    }
    if (method !== undefined && method.trim().toUpperCase() !== 'GET') {
      return {
        ok: false,
        status: 405,
        code: 'METHOD_NOT_ALLOWED',
        message: 'Only GET staff/audit-logs is allowlisted.',
        allow: 'GET',
      }
    }
  }

  if (prefix === 'order-media') {
    if (normalized.length !== 2 || normalized[1] !== 'pds-logs') {
      return {
        ok: false,
        status: 403,
        code: 'PROXY_PREFIX_FORBIDDEN',
        message: 'Only GET order-media/pds-logs is allowlisted.',
      }
    }
    if (method !== undefined && method.trim().toUpperCase() !== 'GET') {
      return {
        ok: false,
        status: 405,
        code: 'METHOD_NOT_ALLOWED',
        message: 'Only GET order-media/pds-logs is allowlisted.',
        allow: 'GET',
      }
    }
  }

  return {
    ok: true,
    adminPath: `/admin/${normalized.map(s => encodeURIComponent(s)).join('/')}`,
    prefix,
  }
}

export function validateAdminProxyMethod(
  prefix: string,
  adminPath: string,
  rawMethod: string
): ProxyMethodValidationResult {
  const method = rawMethod.trim().toUpperCase()

  if (prefix === 'products' && PRODUCT_STATUS_PATH_RE.test(adminPath)) {
    if (method !== 'POST') {
      return {
        ok: false,
        status: 405,
        code: 'METHOD_NOT_ALLOWED',
        allow: 'POST',
        message: '仅支持 POST 请求 / Only POST is allowed.',
      }
    }
    return { ok: true }
  }

  if (prefix === 'products' && adminPath === PRODUCT_OPTION_SUGGESTIONS_PATH) {
    if (method !== 'GET') {
      return {
        ok: false,
        status: 405,
        code: 'METHOD_NOT_ALLOWED',
        allow: 'GET',
        message: '仅支持 GET 请求 / Only GET is allowed.',
      }
    }
    return { ok: true }
  }

  if (prefix === 'products' && PRODUCT_OPTION_SYNC_PATH_RE.test(adminPath)) {
    if (method !== 'POST') {
      return {
        ok: false,
        status: 405,
        code: 'METHOD_NOT_ALLOWED',
        allow: 'POST',
        message: '仅支持 POST 请求 / Only POST is allowed.',
      }
    }
    return { ok: true }
  }

  if (
    prefix === 'products' &&
    (adminPath === PRODUCT_OPTION_GOVERNANCE_PATH ||
      adminPath === PRODUCT_OPTION_GOVERNANCE_PRODUCTS_PATH)
  ) {
    if (method !== 'GET') {
      return {
        ok: false,
        status: 405,
        code: 'METHOD_NOT_ALLOWED',
        allow: 'GET',
        message: '仅支持 GET 请求 / Only GET is allowed.',
      }
    }
    return { ok: true }
  }

  if (prefix === 'products' && adminPath === PRODUCT_OPTION_GOVERNANCE_LIBRARY_PATH) {
    if (method !== 'PUT') {
      return {
        ok: false,
        status: 405,
        code: 'METHOD_NOT_ALLOWED',
        allow: 'PUT',
        message: '仅支持 PUT 请求 / Only PUT is allowed.',
      }
    }
    return { ok: true }
  }

  if (
    prefix === 'products' &&
    (adminPath === PRODUCT_OPTION_GOVERNANCE_MERGE_PREVIEW_PATH ||
      adminPath === PRODUCT_OPTION_GOVERNANCE_MERGE_APPLY_PATH)
  ) {
    if (method !== 'POST') {
      return {
        ok: false,
        status: 405,
        code: 'METHOD_NOT_ALLOWED',
        allow: 'POST',
        message: '仅支持 POST 请求 / Only POST is allowed.',
      }
    }
    return { ok: true }
  }

  if (prefix === 'r2-media-upload' || prefix === 'r2-video-upload') {
    if (method !== 'POST') {
      return {
        ok: false,
        status: 405,
        code: 'METHOD_NOT_ALLOWED',
        allow: 'POST',
        message: '仅支持 POST 请求 / Only POST is allowed.',
      }
    }
    return { ok: true }
  }

  if (adminPath === '/admin/customer-tools/search' || adminPath === '/admin/sms-consent-submissions') {
    if (method !== 'GET') {
      return {
        ok: false,
        status: 405,
        code: 'METHOD_NOT_ALLOWED',
        allow: 'GET',
        message: '仅支持 GET 请求 / Only GET is allowed.',
      }
    }
    return { ok: true }
  }

  if (adminPath === '/admin/customer-tools/preview-codes') {
    if (method !== 'POST') {
      return {
        ok: false,
        status: 405,
        code: 'METHOD_NOT_ALLOWED',
        allow: 'POST',
        message: '仅支持 POST 请求 / Only POST is allowed.',
      }
    }
    return { ok: true }
  }

  if (prefix === 'payment-bills') {
    const rest = adminPath.slice('/admin/payment-bills'.length)
    if (rest === '/standard_checkout' || rest.startsWith('/standard_checkout/')) {
      if (!/^\/standard_checkout\/[1-9]\d{0,15}$/.test(rest) || method !== 'GET') {
        return {
          ok: false,
          status: 405,
          code: 'METHOD_NOT_ALLOWED',
          allow: 'GET',
          message: '仅支持 GET 请求 / Only GET is allowed.',
        }
      }
      return { ok: true }
    }
  }

  if (prefix === 'unified-orders') {
    const rest = adminPath.slice('/admin/unified-orders'.length)
    const isListOrCreate = rest === ''
    const isProductSearch = rest === '/products'
    const isPaymentLinkClaim = rest === '/payment-links/claim'
    const hasReservedOrderId =
      rest.startsWith('/pricing/') ||
      rest.startsWith('/milestones/') ||
      rest.startsWith('/payment-links/') ||
      rest.startsWith('/products/') ||
      rest.startsWith('/manual-refunds/') ||
      rest.startsWith('/stage-media/') ||
      rest.startsWith('/progress-notices/') ||
      rest.startsWith('/progress-notice-emails/')
    const isDetail =
      /^\/[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/.test(rest) &&
      rest !== '/pricing' &&
      rest !== '/milestones' &&
      rest !== '/payment-links' &&
      rest !== '/products' &&
      rest !== '/manual-refunds' &&
      rest !== '/stage-media' &&
      rest !== '/progress-notices' &&
      rest !== '/progress-notice-emails'
    const isPatchAction =
      /^\/[A-Za-z0-9][A-Za-z0-9_-]{0,127}\/(?:pricing|milestones)$/.test(rest) &&
      !hasReservedOrderId
    const isManualRefunds =
      /^\/[A-Za-z0-9][A-Za-z0-9_-]{0,127}\/manual-refunds$/.test(rest) &&
      !hasReservedOrderId
    const isProgressNotices =
      /^\/[A-Za-z0-9][A-Za-z0-9_-]{0,127}\/progress-notices$/.test(rest) &&
      !hasReservedOrderId
    const isProgressNoticeAction =
      /^\/[A-Za-z0-9][A-Za-z0-9_-]{0,127}\/progress-notices\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\/(?:retry|notice-link)$/i.test(
        rest
      ) && !hasReservedOrderId
    const isProgressNoticeBatchPost =
      rest === '/progress-notices/batch/preview' ||
      rest === '/progress-notices/batch' ||
      /^\/progress-notices\/batches\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\/notice-link$/i.test(
        rest
      ) ||
      /^\/progress-notice-emails\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\/retry$/i.test(
        rest
      )
    const isProgressNoticeBatchStatus =
      /^\/progress-notices\/batches\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(
        rest
      )
    const isStageMediaPost =
      /^\/[A-Za-z0-9][A-Za-z0-9_-]{0,127}\/stage-media(?:\/(?:versions|presign))?$/.test(rest) &&
      !hasReservedOrderId
    const isStageMediaVersionVisibility =
      /^\/[A-Za-z0-9][A-Za-z0-9_-]{0,127}\/stage-media\/versions\/visibility$/.test(rest) &&
      !hasReservedOrderId
    const isStageMediaItem =
      /^\/[A-Za-z0-9][A-Za-z0-9_-]{0,127}\/stage-media\/[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/.test(
        rest
      ) &&
      !isStageMediaPost &&
      !hasReservedOrderId

    if (
      isPaymentLinkClaim ||
      isManualRefunds ||
      isStageMediaPost ||
      isProgressNoticeAction ||
      isProgressNoticeBatchPost
    ) {
      if (method !== 'POST') {
        return {
          ok: false,
          status: 405,
          code: 'METHOD_NOT_ALLOWED',
          allow: 'POST',
          message: '仅支持 POST 请求 / Only POST is allowed.',
        }
      }
      return { ok: true }
    }
    if (isProductSearch || isProgressNoticeBatchStatus) {
      if (method !== 'GET') {
        return {
          ok: false,
          status: 405,
          code: 'METHOD_NOT_ALLOWED',
          allow: 'GET',
          message: '仅支持 GET 请求 / Only GET is allowed.',
        }
      }
      return { ok: true }
    }
    if (isListOrCreate || isProgressNotices) {
      if (method !== 'GET' && method !== 'POST') {
        return {
          ok: false,
          status: 405,
          code: 'METHOD_NOT_ALLOWED',
          allow: 'GET, POST',
          message: '仅支持 GET 或 POST 请求 / Only GET or POST is allowed.',
        }
      }
      return { ok: true }
    }
    if (isDetail) {
      if (method !== 'GET') {
        return {
          ok: false,
          status: 405,
          code: 'METHOD_NOT_ALLOWED',
          allow: 'GET',
          message: '仅支持 GET 请求 / Only GET is allowed.',
        }
      }
      return { ok: true }
    }
    if (isStageMediaVersionVisibility) {
      if (method !== 'PATCH') {
        return {
          ok: false,
          status: 405,
          code: 'METHOD_NOT_ALLOWED',
          allow: 'PATCH',
          message: '仅支持 PATCH 请求 / Only PATCH is allowed.',
        }
      }
      return { ok: true }
    }
    if (isStageMediaItem) {
      if (method === 'PATCH' || method === 'DELETE') return { ok: true }
      return {
        ok: false,
        status: 405,
        code: 'METHOD_NOT_ALLOWED',
        allow: 'PATCH, DELETE',
        message: 'Only PATCH or DELETE is allowed.',
      }
    }
    if (isPatchAction) {
      if (method !== 'PATCH') {
        return {
          ok: false,
          status: 405,
          code: 'METHOD_NOT_ALLOWED',
          allow: 'PATCH',
          message: '仅支持 PATCH 请求 / Only PATCH is allowed.',
        }
      }
      return { ok: true }
    }
    return {
      ok: false,
      status: 405,
      code: 'METHOD_NOT_ALLOWED',
      allow: 'GET, POST, PATCH',
      message: '不支持的请求方法 / Method not allowed.',
    }
  }

  if (prefix === 'order-progress-links') {
    const rest = adminPath.slice('/admin/order-progress-links'.length)
    if (rest === '') {
      if (method !== 'GET' && method !== 'POST') {
        return {
          ok: false,
          status: 405,
          code: 'METHOD_NOT_ALLOWED',
          allow: 'GET, POST',
          message: '仅支持 GET 或 POST 请求 / Only GET or POST is allowed.',
        }
      }
      return { ok: true }
    }
    if (rest === '/orders' || rest === '/customers/search') {
      if (method !== 'GET') {
        return {
          ok: false,
          status: 405,
          code: 'METHOD_NOT_ALLOWED',
          allow: 'GET',
          message: '仅支持 GET 请求 / Only GET is allowed.',
        }
      }
      return { ok: true }
    }
    if (/^\/[A-Za-z0-9_-]{1,80}\/revoke$/.test(rest)) {
      if (method !== 'POST') {
        return {
          ok: false,
          status: 405,
          code: 'METHOD_NOT_ALLOWED',
          allow: 'POST',
          message: '仅支持 POST 请求 / Only POST is allowed.',
        }
      }
      return { ok: true }
    }
    return {
      ok: false,
      status: 405,
      code: 'METHOD_NOT_ALLOWED',
      allow: 'GET, POST',
      message: '不支持的请求方法 / Method not allowed.',
    }
  }

  if (prefix === 'order-progress-queue') {
    const rest = adminPath.slice('/admin/order-progress-queue'.length)
    if (rest === '') {
      if (method !== 'GET') {
        return {
          ok: false,
          status: 405,
          code: 'METHOD_NOT_ALLOWED',
          allow: 'GET',
          message: '仅支持 GET 请求 / Only GET is allowed.',
        }
      }
      return { ok: true }
    }
    if (/^\/[A-Za-z0-9_-]{1,128}\/dismiss$/.test(rest)) {
      if (method !== 'POST') {
        return {
          ok: false,
          status: 405,
          code: 'METHOD_NOT_ALLOWED',
          allow: 'POST',
          message: '仅支持 POST 请求 / Only POST is allowed.',
        }
      }
      return { ok: true }
    }
    return {
      ok: false,
      status: 405,
      code: 'METHOD_NOT_ALLOWED',
      allow: 'GET, POST',
      message: '不支持的请求方法 / Method not allowed.',
    }
  }

  if (prefix === 'short-links') {
    const rest = adminPath.slice('/admin/short-links'.length)
    if (rest === '') {
      if (method !== 'GET' && method !== 'POST') {
        return {
          ok: false,
          status: 405,
          code: 'METHOD_NOT_ALLOWED',
          allow: 'GET, POST',
          message: '仅支持 GET 或 POST 请求 / Only GET or POST is allowed.',
        }
      }
      return { ok: true }
    }
    if (/^\/(?:p|pay|g)\/[a-zA-Z0-9][a-zA-Z0-9_-]{2,31}\/revoke$/.test(rest)) {
      if (method !== 'POST') {
        return {
          ok: false,
          status: 405,
          code: 'METHOD_NOT_ALLOWED',
          allow: 'POST',
          message: '仅支持 POST 请求 / Only POST is allowed.',
        }
      }
      return { ok: true }
    }
    return {
      ok: false,
      status: 405,
      code: 'METHOD_NOT_ALLOWED',
      allow: 'GET, POST',
      message: '不支持的请求方法 / Method not allowed.',
    }
  }

  if (prefix === 'tracking') {
    const rest = adminPath.slice('/admin/tracking'.length)
    if (rest === '/rules') {
      if (method === 'GET' || method === 'PUT') return { ok: true }
      return { ok: false, status: 405, code: 'METHOD_NOT_ALLOWED', allow: 'GET, PUT',
        message: '仅支持 GET 或 PUT / Only GET or PUT is allowed.' }
    }
    if (
      rest === '/overview' ||
      rest === '/inquiry-summary' ||
      rest === '/events' ||
      rest === '/attributions' ||
      rest === '/channels' ||
      rest === '/schema' ||
      rest === '/audit' ||
      rest === '/feeds/status' ||
      rest === '/feeds/audit' ||
      rest === '/feeds/sample' ||
      /^\/events\/[A-Za-z0-9_.:-]{1,128}$/.test(rest)
    ) {
      if (method !== 'GET') {
        return {
          ok: false,
          status: 405,
          code: 'METHOD_NOT_ALLOWED',
          allow: 'GET',
          message: '仅支持 GET 请求 / Only GET is allowed.',
        }
      }
      return { ok: true }
    }
    if (
      rest === '/dispatch' ||
      /^\/rules\/(?:validate|preview|publish|rollback)$/.test(rest) ||
      rest === '/feeds/refresh' ||
      /^\/events\/[A-Za-z0-9_.:-]{1,128}\/replay$/.test(rest) ||
      /^\/channels\/(?:meta|pinterest|ga4)\/test-event$/.test(rest)
    ) {
      if (method !== 'POST') {
        return {
          ok: false,
          status: 405,
          code: 'METHOD_NOT_ALLOWED',
          allow: 'POST',
          message: '仅支持 POST 请求 / Only POST is allowed.',
        }
      }
      return { ok: true }
    }
    if (
      /^\/channels\/(?:ga4|google_ads|meta|pinterest|tiktok|clarity|gtm_restricted|site_verifications)(?:\/secret)?$/.test(
        rest
      )
    ) {
      if (method !== 'PUT') {
        return {
          ok: false,
          status: 405,
          code: 'METHOD_NOT_ALLOWED',
          allow: 'PUT',
          message: '仅支持 PUT 请求 / Only PUT is allowed.',
        }
      }
      return { ok: true }
    }
    return {
      ok: false,
      status: 405,
      code: 'METHOD_NOT_ALLOWED',
      allow: 'GET, POST, PUT',
      message: '不支持的请求方法 / Method not allowed.',
    }
  }

  if (prefix === 'comms') {
    const rest = adminPath.slice('/admin/comms'.length)
    if (
      rest === '/overview' ||
      rest === '/channels' ||
      rest === '/templates' ||
      rest === '/logs'
    ) {
      if (method !== 'GET') {
        return {
          ok: false,
          status: 405,
          code: 'METHOD_NOT_ALLOWED',
          allow: 'GET',
          message: '仅支持 GET 请求 / Only GET is allowed.',
        }
      }
      return { ok: true }
    }
    if (/^\/channels\/(?:sms_channel|internal_recipients)$/.test(rest)) {
      if (method !== 'PUT') {
        return {
          ok: false,
          status: 405,
          code: 'METHOD_NOT_ALLOWED',
          allow: 'PUT',
          message: '仅支持 PUT 请求 / Only PUT is allowed.',
        }
      }
      return { ok: true }
    }
    if (/^\/templates\/(?:email|sms)\/[a-z][a-z0-9_]{0,63}$/.test(rest)) {
      if (method !== 'GET' && method !== 'PUT') {
        return {
          ok: false,
          status: 405,
          code: 'METHOD_NOT_ALLOWED',
          allow: 'GET, PUT',
          message: '仅支持 GET 或 PUT 请求 / Only GET or PUT is allowed.',
        }
      }
      return { ok: true }
    }
    if (
      /^\/templates\/(?:email|sms)\/[a-z][a-z0-9_]{0,63}\/(?:reset|preview)$/.test(rest) ||
      rest === '/test-send' ||
      /^\/logs\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\/retry$/i.test(rest)
    ) {
      if (method !== 'POST') {
        return {
          ok: false,
          status: 405,
          code: 'METHOD_NOT_ALLOWED',
          allow: 'POST',
          message: '仅支持 POST 请求 / Only POST is allowed.',
        }
      }
      return { ok: true }
    }
    if (rest === '/sms-suppressions') {
      if (method !== 'GET' && method !== 'POST') {
        return {
          ok: false,
          status: 405,
          code: 'METHOD_NOT_ALLOWED',
          allow: 'GET, POST',
          message: '仅支持 GET 或 POST 请求 / Only GET or POST is allowed.',
        }
      }
      return { ok: true }
    }
    if (/^\/sms-suppressions\/%2B[1-9]\d{6,14}$/i.test(rest)) {
      if (method !== 'DELETE') {
        return {
          ok: false,
          status: 405,
          code: 'METHOD_NOT_ALLOWED',
          allow: 'DELETE',
          message: '仅支持 DELETE 请求 / Only DELETE is allowed.',
        }
      }
      return { ok: true }
    }
    return {
      ok: false,
      status: 405,
      code: 'METHOD_NOT_ALLOWED',
      allow: 'GET, POST, PUT, DELETE',
      message: '不支持的请求方法 / Method not allowed.',
    }
  }

  if (adminPath === '/admin/staff/audit-logs') {
    if (method !== 'GET') {
      return {
        ok: false,
        status: 405,
        code: 'METHOD_NOT_ALLOWED',
        allow: 'GET',
        message: '仅支持 GET 请求 / Only GET is allowed.',
      }
    }
    return { ok: true }
  }

  if (prefix === 'order-media') {
    if (adminPath !== '/admin/order-media/pds-logs' || method !== 'GET') {
      return {
        ok: false,
        status: 405,
        code: 'METHOD_NOT_ALLOWED',
        allow: 'GET',
        message: '仅支持 GET 请求 / Only GET is allowed.',
      }
    }
    return { ok: true }
  }

  if (prefix === 'customer-profiles') {
    const rest = adminPath.slice('/admin/customer-profiles'.length)
    const isListOrCreate = rest === ''
    const isDetailOrUpdate =
      /^\/[^/]+$/.test(rest) && rest !== '/merge' && rest !== '/identities'
    const isPostOnly =
      rest === '/merge' ||
      rest === '/merge/preview' ||
      /^\/[^/]+\/identities$/.test(rest) ||
      /^\/[^/]+\/identities\/CID_[0-9A-F]{32}\/revoke$/.test(rest)

    if (isListOrCreate) {
      if (method !== 'GET' && method !== 'POST') {
        return {
          ok: false,
          status: 405,
          code: 'METHOD_NOT_ALLOWED',
          allow: 'GET, POST',
          message: '仅支持 GET 或 POST 请求 / Only GET or POST is allowed.',
        }
      }
      return { ok: true }
    }

    if (isDetailOrUpdate) {
      if (method !== 'GET' && method !== 'PATCH') {
        return {
          ok: false,
          status: 405,
          code: 'METHOD_NOT_ALLOWED',
          allow: 'GET, PATCH',
          message: '仅支持 GET 或 PATCH 请求 / Only GET or PATCH is allowed.',
        }
      }
      return { ok: true }
    }

    if (isPostOnly) {
      if (method !== 'POST') {
        return {
          ok: false,
          status: 405,
          code: 'METHOD_NOT_ALLOWED',
          allow: 'POST',
          message: '仅支持 POST 请求 / Only POST is allowed.',
        }
      }
      return { ok: true }
    }

    return {
      ok: false,
      status: 405,
      code: 'METHOD_NOT_ALLOWED',
      allow: 'GET, POST, PATCH',
      message: '不支持的请求方法 / Method not allowed.',
    }
  }

  return { ok: true }
}

export function buildUpstreamAdminUrl(
  backendOrigin: string,
  adminPath: string,
  rawSearch: string
): string | null {
  try {
    const base = new URL(backendOrigin)
    const cleanSearch = rawSearch ? (rawSearch.startsWith('?') ? rawSearch : `?${rawSearch}`) : ''
    const resolved = new URL(`${adminPath}${cleanSearch}`, base)
    if (resolved.origin !== base.origin) return null
    if (!resolved.pathname.startsWith('/admin/')) return null
    return resolved.toString()
  } catch {
    return null
  }
}
