import {
  SELF_SERVE_PDF_ERROR,
  type AdminCustomerIdentityAddRequest,
  type AdminCustomerIdentityResponse,
  type AdminCustomerIdentityRevokeRequest,
  type AdminCustomerMergePreviewRequest,
  type AdminCustomerMergePreviewResponse,
  type AdminCustomerMergeRequest,
  type AdminCustomerMergeResponse,
  type AdminCustomerProfileCreateRequest,
  type AdminCustomerProfileDetailResponse,
  type AdminCustomerProfileListResponse,
  type AdminCustomerProfileMutationResponse,
  type AdminCustomerProfileQuery,
  type AdminCustomerProfileUpdateRequest,
  type AdminOrderProductSearchResponse,
  type AdminUnifiedOrderCreateRequest,
  type AdminUnifiedOrderDetailResponse,
  type AdminUnifiedOrderListResponse,
  type AdminUnifiedOrderMilestonesRequest,
  type AdminUnifiedOrderPricingRequest,
  type AdminUnifiedOrderQuery,
  type AdminUnifiedOrderResponse,
  type AdminOrderProgressCreateRequest,
  type AdminOrderProgressCreateResponse,
  type AdminOrderProgressDismissResponse,
  type AdminOrderProgressListRequest,
  type AdminOrderProgressListResponse,
  type AdminOrderProgressNoticeLinkResponse,
  type AdminOrderProgressNoticeRequest,
  type AdminOrderProgressNoticeResponse,
  type AdminOrderProgressNoticeRetryResponse,
  type AdminOrderProgressNoticesResponse,
  type StageBatchLinkResponse,
  type StageBatchPreviewResponse,
  type StageBatchRequest,
  type StageBatchResponse,
  type StageEmailDelivery,
  type StageNoticeSubmitResponse,
  type AdminOrderProgressOrdersResponse,
  type AdminOrderProgressQueueRequest,
  type AdminOrderProgressQueueResponse,
  type AdminOrderProgressRevokeResponse,
  type AdminOrderProgressSearchResponse,
  type LatestChatDelivery,
  type LiveChatRecipientMode,
  type ProgressNoticeRecipientResolution,
  type AdminShortLinkCreateRequest,
  type AdminShortLinkCreateResponse,
  type AdminShortLinkListRequest,
  type AdminShortLinkListResponse,
  type AdminShortLinkRevokeResponse,
  type ShortLinkNamespace,
  type CardPaymentAddress,
  type CardPaymentChannel,
  type CardPaymentSubmittedContact,
  type ManualRefundRequest,
  type ManualRefundResponse,
  type OrderPaymentLink,
  type OrderStageMediaCommitRequest,
  type OrderStageMediaPresignRequest,
  type OrderStageMediaPresignResponse,
  type OrderStageMediaResponse,
  type OrderStageMediaVersionRequest,
  type OrderStageMediaVersionResponse,
  type OrderStageMediaVersionVisibilityRequest,
  type OrderStageMediaVersionVisibilityResponse,
  type OrderStageMediaVisibilityRequest,
  type PaymentBillAddress,
  type PaymentBillDetail,
  type PaymentBillRef,
  type PaymentBillSource,
  type PaymentBillsListResponse,
  type PaymentBillsQuery,
  type StaffProductStatus,
  type StaffProductStatusResult,
  type PaymentLinkClaimRequest,
  type PaymentLinkClaimResponse,
} from '@d4u/contracts'

export type {
  CardPaymentAddress,
  CardPaymentChannel,
  CardPaymentSubmittedContact,
  LatestChatDelivery,
  LiveChatRecipientMode,
  PaymentBillAddress,
  ProgressNoticeRecipientResolution,
}
import { stripBasePath, withBasePath } from './base-path'
import {
  getTransitionDeniedMessage,
  isTransitionDeniedErrorCode,
  type TransitionDeniedErrorCode,
} from './transition-capabilities'
import {
  ADMIN_IMAGE_MAX_EDGE_PX,
  ImagePreprocessError,
  preprocessImageForDirectUpload,
  type PreprocessImageOptions,
  type PreprocessedImageResult,
} from './browser-image-preprocess'
import {
  VideoPreprocessError,
  prepareProductVideoBundle,
  type BrowserVideoPreprocessRuntime,
} from './browser-video-preprocess'
import {
  extractSingleR2ContentType,
  validateClientAdminR2UploadUrl,
  validatePublishedAdminCdnUrl,
} from './r2-upload-url'
import {
  displayDimensions,
  type UploadDimensions,
  isImageUploadMimeType,
  type DirectImageUploadCompleteRequest,
  type DirectImageUploadCompleteResponse,
  type DirectImageUploadPrepareRequest,
  type DirectImageUploadPrepareResponse,
} from '../../../../packages/contracts/src/media-upload.ts'
import type {
  AdminCustomerSummary,
  AdminPaymentCard,
  AdminProductCategory,
  AdminProductSummary,
  AdminProductTag,
  ArtifactKind,
  ArtifactReviewDecision,
  CombinedPaymentConflict,
  CreateShippingFeeBillInput,
  CustomerSearchQuery,
  CustomerSearchResponse,
  CustomOrderDbStatus,
  CustomOrderDetailResponse,
  CustomOrderRecord,
  CustomOrderSpecs,
  CustomOutboxEventRecord,
  CustomRefundReceipt,
  CustomRefundRecord,
  FulfillmentStageNo,
  LegacyInvoiceRecord,
  LegacyWpOrderRaw,
  ManualInvoiceDetailResponse,
  ManualInvoiceItem,
  ManualInvoiceListResponse,
  NativeMedusaOrderRecord,
  OrderCenterDetail,
  OrderCenterListResponse,
  OutboxDeliveryChannel,
  OutboxStatus,
  PaymentAnomalyRecord,
  PaymentCardItemKind,
  ProductAttributesRecord,
  ProductPricingSpecBatchResponse,
  ProductPricingSpecResponse,
  RefundStatus,
  ReviewListResponse,
  ReviewModerationSettings,
  ReviewSection,
  ShippingFeeBillDTO,
  ShippingFeeBillRefundDTO,
  ShippingFeeBillSourceOrderType,
  ShippingFeeBillStatus,
  StaffIamPublicConfig,
  StaffLogoutResponse,
  StaffSession,
  StoreCustomProductPricing,
  StorefrontPreviewCodeResponse,
  WorkbenchContext,
} from './admin-types'

const CODE_MESSAGES: Record<string, string> = {
  UNAUTHORIZED: '登录会话已过期，请重新登录 / Session expired, please sign in again.',
  FORBIDDEN: '当前账号无权执行该操作 / You do not have permission for this action.',
  CSRF_FORBIDDEN: '请求来源校验失败，请刷新页面后重试 / Cross-origin request rejected (CSRF).',
  NOT_FOUND: '未找到对应记录 / Record not found.',
  PASSWORD_LOGIN_DISABLED: '当前环境已关闭密码登录，请使用飞书 IAM 登录 / Password login is disabled.',
  ADMIN_ACCESS_PENDING: '当前账号尚未开通运营台权限 / Admin Access Pending.',
  PAYMENT_CONFLICT: '订单状态或报价提案存在冲突，请刷新后核对 / Payment or quote conflict.',
  PREVIOUS_STAGE_NOT_APPROVED: '前序阶段交付物尚未确认定稿，无法推进 / Previous stage deliverable must be approved first.',
  STAGE_GATE_NOT_MET: '未满足阶段推进门槛 / Stage gate threshold not met.',
  STAGE_THRESHOLD_CONFIRMATION_REQUIRED: '当前实付金额未达本阶段要求阈值，请确认后再推进 / Paid amount below stage threshold; confirm to proceed.',
  OVERRIDE_AUDIT_REQUIRED: '特批放行必须填写审计理由与审批凭据 / Override audit details required.',
  FINAL_PAYMENT_REQUIRED_BEFORE_SHIP: '发货前必须全额结清尾款 / Final payment required before shipment.',
  INTERNAL_PRODUCT: '内部草稿商品不可上架或调整公开状态 / Internal draft product cannot be published.',
  PRODUCT_STATUS_CONFLICT: '当前商品状态不支持直接上下架 / Product status cannot be switched directly.',
  PRODUCT_NOT_FOUND: '未找到对应商品 / Product not found.',
  INVALID_PRODUCT_STATUS_REQUEST: '商品状态变更请求无效 / Invalid product status request.',
  REFUND_EVIDENCE_REQUIRED: '非网关直连支付必须提供线下退款凭据 / Offline refund reference required.',
  COMBINED_PAYMENT_CONFLICT: '合并收款卡片包含不可收款或金额冲突项 / Combined payment card conflict.',
  UNPAID_SHIPPING_BILL_WARNING: '该订单存在未支付的物流账单 / Unpaid shipping fee bill exists for this order.',
  SHIPPING_BILL_NOT_PAYABLE: '物流账单当前不可支付 / Shipping fee bill is not payable.',
  OCEAN_LIMIT_EXCEEDED: '金额达到或超过 Oceanpayment 限额 / Oceanpayment limit reached.',
  CONFLICT: '数据版本已更新，请刷新后重试 / Record version conflict, please refresh.',
  DIRECT_UPLOAD_REQUIRED: '上传通道已更新，请刷新页面后重试 / Upload service updated, please refresh and try again.',
  INVALID_MEDIA_FILE: '图片格式或文件大小不符合要求（仅支持 WebP/JPG/PNG/GIF，最大 10MB）/ Invalid image file.',
  INVALID_UPLOAD_TICKET: '上传已过期，请重新上传 / Upload expired, please try again.',
  UPLOAD_CONFLICT: '文件上传未完成或已变更，请重新上传 / Upload incomplete, please try again.',
  RATE_LIMITED: '上传过于频繁，请稍后重试 / Too many upload requests.',
  UPSTREAM_UNAVAILABLE: '后端服务暂不可达，请稍后重试 / Backend service unavailable.',
  CUSTOMER_ACCESS_DENIED: '当前账号无权查看客户列表 / You do not have permission to view customers.',
  ORDER_ACCESS_DENIED: '当前账号无订单查看权限，无法按订单号检索客户 / You do not have order access to search by order number.',
  INVALID_CUSTOMER_QUERY: '搜索条件格式无效，请检查后重试 / Invalid search query.',
  CUSTOMER_SEARCH_UNAVAILABLE: '客户搜索服务暂时不可用，请稍后重试 / Customer search is temporarily unavailable.',
  CUSTOMER_NOT_FOUND: '未找到该客户记录 / Customer not found.',
  CRM_ID_CONFLICT:
    '双方客户绑定了不同的 CRM 编号，无法直接合并，请先核实 CRM 归属 / Cannot merge customers linked to different CRM IDs.',
  CUSTOMER_VERSION_CONFLICT:
    '客户主档信息已被他人更新（数据版本冲突），请刷新最新档案后重试 / Customer profile was updated elsewhere; please refresh and retry.',
  VERSION_CONFLICT:
    '客户主档信息已被他人更新（数据版本冲突），请刷新最新档案后重试 / Record version conflict; please refresh and retry.',
  CUSTOMER_IDENTITY_CONFLICT:
    '该邮箱已归属其他客户或存在账号冲突，无法绑定或迁移 / Email belongs to another customer or has an account conflict.',
  EMAIL_CONFLICT:
    '该邮箱已归属其他客户或存在账号冲突，无法绑定或迁移 / Email conflict with another customer.',
  CUSTOMER_SELF_MERGE:
    '不能将客户合并到自身，请选择另一位活跃客户 / Cannot merge a customer into itself.',
  SELF_MERGE:
    '不能将客户合并到自身，请选择另一位活跃客户 / Cannot merge a customer into itself.',
  CYCLE_DETECTED:
    '检测到合并链闭环，操作已拦截，请核查客户合并关系 / Merge cycle detected; operation blocked.',
  CUSTOMER_NOT_ACTIVE:
    '当前客户主档非活跃状态（可能已合并或处于待核），仅活跃主档支持此操作 / Only active customer profiles support this action.',
  ALREADY_MERGED:
    '该客户主档已完成合并，请前往目标主档继续操作 / This customer profile is already merged.',
  IDENTITY_ALREADY_REVOKED:
    '该邮箱授权已处于撤销状态，无需重复操作 / This email authorization is already revoked.',
  MERGE_REQUEST_CONFLICT:
    '相同的合并请求编号已被用于其他参数，请刷新后重新发起合并 / Duplicate merge request ID with different parameters; please refresh and retry.',
  INVALID_MERGE:
    '合并参数不完整或无效，请检查源客户、目标客户与合并原因 / Invalid merge parameters.',
  INVALID_CUSTOMER_REQUEST:
    '客户主档请求参数无效，请检查输入格式后重试 / Invalid customer profile request.',
  CUSTOMER_MASTER_UNAVAILABLE:
    '客户主档服务暂时不可用，请稍后重试 / Customer master service is temporarily unavailable.',
  ORDER_VERSION_CONFLICT:
    '订单已被他人修改，请刷新最新订单数据后重试 / Order version conflict; please refresh and retry.',
  FULL_PAYMENT_REQUIRED:
    '订单尚未结清全款（含产品总价与运费），无法发货或完结 / Full payment is required before shipping or completion.',
  ORDER_NOT_FOUND:
    '未找到对应的订单 / Order not found.',
  INVALID_ORDER_REQUEST:
    '订单请求参数无效，请核对客户号、金额、时间与物流信息后重试 / Invalid order request parameters.',
  ORDER_MASTER_UNAVAILABLE:
    '订单服务暂时不可用，请稍后重试 / Order service is temporarily unavailable.',
  CLAIM_UNAVAILABLE:
    '当前账单或所选订单暂不可关联认领（请核实订单客户归属、未付余额与账单风险状态）/ Payment claim is unavailable for this bill or order.',
  CLAIMS_DISABLED:
    '当前环境暂未开启账单认领功能 / Payment claim is disabled in this environment.',
  IDEMPOTENCY_CONFLICT:
    '重复的认领请求编号对应了不同参数，请刷新后重试 / Idempotency key conflict; please refresh and retry.',
  ALLOCATION_CONFLICT:
    '该笔收款的分摊记录存在并发冲突，请刷新后核对 / Payment allocation conflict; please refresh.',
  PAYMENT_REVIEW_REQUIRED:
    '该笔收款需人工复核后方可操作 / Payment requires review before claiming.',
  PRODUCT_REQUIRED:
    '标品订单必须选择已上架商品 / A published product is required for standard orders.',
  INVALID_PRODUCT:
    '所选商品或规格不可用，请重新选择 / Selected product or variant is unavailable.',
  GENERIC_CUSTOM_PRODUCT_REQUIRED:
    '通用定制商品暂未初始化，请联系管理员 / Generic custom product is not initialized.',
  REFUND_EXCEEDS_NET_PAID:
    '登记退款金额超过订单当前净实付余额 / Refund amount exceeds current net paid balance.',
  REFUND_EXCEEDS_SOURCE:
    '登记退款金额超过所选入账流水的剩余可退余额 / Refund amount exceeds remaining balance of the selected payment.',
  REFUND_BALANCE_CONFLICT:
    '订单收款余额发生变动，请刷新最新订单后重试 / Payment balance changed; please refresh and retry.',
  STAGE_NOT_REACHED:
    '当前阶段尚未解锁，无法添加或新建素材版本 / This stage is not unlocked yet.',
  PREVIOUS_PRODUCTION_STEP_REQUIRED:
    '请先添加上一步生产环节的可见素材后再继续 / Add visible media for the previous production step first.',
  CURRENT_VERSION_EMPTY:
    '当前最新版本暂无可见素材，请先添加素材后再新建版本 / Add visible media to the latest version before creating a new version.',
  STAGE_VERSION_NOT_FOUND:
    '目标版本不存在或已变动，请刷新订单后重试 / Stage version not found; please refresh and retry.',
  STAGE_MEDIA_NOT_FOUND:
    '未找到对应素材记录，请刷新订单后重试 / Stage media item not found; please refresh and retry.',
  UPLOAD_NOT_FOUND:
    '文件尚未上传完成，请重新上传 / Uploaded file was not found; please upload again.',
  INVALID_UPLOADED_MEDIA:
    '文件校验未通过，请重新选择图片或视频上传 / Uploaded file could not be verified; please try again.',
  UPLOAD_VERIFICATION_FAILED:
    '文件核验暂时不可用，请稍后重试 / File verification is temporarily unavailable; please retry.',
  MEDIA_ALREADY_REGISTERED:
    '该素材已保存，无需重复提交 / This media file has already been saved.',
  VERSION_MEDIA_LIMIT_REACHED:
    '当前版本已达素材上限，可点击「新建版本」继续添加 / This version has reached the media limit. Create a new version to add more.',
  INVALID_STAGE_MEDIA_REQUEST:
    '提交的素材信息无效，请检查文件格式与大小后重试 / Invalid stage media request.',
  IAM_LOGIN_REQUIRED:
    '需要有效员工登录会话，请重新登录后重试 / Staff login session required.',
  PREVIEW_RATE_LIMITED: '打开预览过于频繁，请稍后再试 / Too many preview requests. Please try again shortly.',
  READ_ONLY_PREVIEW_FORBIDDEN: '当前账号无权打开该客户的前台客户视角 / You do not have permission to open Storefront Customer View.',
  INVALID_PREVIEW_REQUEST: '预览请求参数无效，请重新打开 / Invalid preview request.',
  PREVIEW_UNAVAILABLE: '前台客户视角服务暂时不可用，请稍后重试 / Storefront Customer View is temporarily unavailable.',
  BILLING_EMAIL_REQUIRED: '该客户暂无可用收款邮箱，仅可发送 $0 纯进度确认通知 / Verified billing email is required before requesting payment.',
  ORDER_PRICE_REQUIRED: '未定价订单仅支持 $0 确认，请先定价后再收款 / Unpriced orders only support $0 confirmation; price the order first to request payment.',
  PROGRESS_NOT_PENDING: '该订单当前已不在待通知队列中，请刷新查看最新状态 / This order is no longer pending notification.',
  AMBIGUOUS_PRODUCT: '存在重名订单号，请从检索列表中勾选 / Multiple matching orders found.',
  DUPLICATE_PRODUCT: '请勿重复选择同一件产品 / Each product can only be selected once.',
  BALANCE_CHANGED: '请核对订单余额和收款金额，再生成链接 / Check the balance and payment amount before creating a link.',
  OWNER_CHANGED: '订单归属已变更，请重新搜索 / Search again to check who owns this order.',
  CUSTOMER_MISMATCH: '单条通知短链仅支持同一位客户的订单 / All selected orders must belong to the same customer.',
  CROSS_CUSTOMER_NOT_ALLOWED: '所选订单不属于同一位客户，请重新勾选 / All selected orders must belong to the same customer.',
  INVALID_CUSTOMER: '请选择有效的客户编号 / Please select a valid customer.',
  SHORT_CODE_TAKEN: '该自定义短码已被占用，请更换后重试 / This short code is already taken.',
  BLOCKED_TARGET: '目标链接域名不在允许范围内 / Target URL host is not allowed.',
  INVALID_LINK: '请检查目标链接、短码或有效期设置 / Please check the target URL, short code, or expiry.',
  SHORTLINK_NOT_CONFIGURED: '短链服务暂未配置，请联系管理员 / Short link service is not configured.',
  SHORTLINK_UNAVAILABLE: '短链服务暂时不可用，请稍后重试 / Short link service is temporarily unavailable.',
  SHORTLINK_CREATE_FAILED: '短链生成失败，请稍后重试 / Short link unavailable.',
  SHORTLINK_REVOKE_FAILED: '进度链接已失效，但短链回收暂未完成，请重试吊销 / Progress link revoked; retry to finish revoking the short link.',
  INVALID_SEARCH: '请输入邮箱、CRM ID、CUS 编号或订单号 / Enter an email, CRM ID, CUS ID, or order number.',
  INVALID_PROGRESS_NOTICE: '请核对通知阶段、素材与文案内容后再发送 / Please check the stage, media selection, and message before sending.',
  INVALID_NOTICE_RECIPIENT: '所选官网账号无效或已变更，请刷新后重新选择 / Selected customer account is invalid or changed. Refresh and select again.',
  NOTICE_MEDIA_CHANGED: '所选阶段的素材已发生变动，请刷新后重新确认发送 / Stage media changed while preparing the notice. Refresh and retry.',
  INVALID_NOTICE_MEDIA: '所选素材中包含已隐藏或暂不支持直发的文件，请刷新后重新勾选 / Selected media includes hidden or unsupported files. Refresh and reselect.',
  MEDIA_METADATA_UNAVAILABLE: '素材核验暂时不可用，请稍后重试 / Media verification is temporarily unavailable. Please retry shortly.',
  MEDIA_METADATA_MISMATCH: '素材信息核验未通过，请刷新后重新勾选 / Media verification failed. Refresh and reselect.',
  NOTICE_NOT_FOUND: '未找到该条发送记录，请刷新后查看 / Notice record not found.',
  NOTICE_UNAVAILABLE: '该条发送记录已取消，无法继续操作 / This notice was cancelled and can no longer be updated.',
  NOTICE_NOT_FAILED: '该条记录当前并非失败状态，无需重试 / Only failed notices can be retried.',
  TEMPLATE_DISABLED: '邮件模板未开启，请先前往通讯设置开启或取消勾选邮件通知 / Email template is disabled.',
  TRACK_UNAVAILABLE: '当前订单暂不支持纯邮件免登录进度链接，请核对客户信息 / Email-only progress link is unavailable for this order.',
  NOTICE_NOT_READY: '聊天通知尚未全部送达，请稍候再获取直达短链 / Live Chat deliveries are not all completed yet.',
  NOTICE_REISSUE_REQUIRED: '原有短链需要重新签发，请点击按钮重新获取 / Please generate a fresh link.',
  BATCH_NOT_FOUND: '未找到对应的批量通知记录，请刷新后重试 / Batch notice record not found.',
  EMAIL_NOT_FAILED: '该邮件记录当前并非失败状态，无需重试 / Only failed emails can be retried.',
  SMTP_UNCONFIRMED_CHECK_PROVIDER_BEFORE_RESENDING:
    '邮件投递状态待核实，不可盲重发，请先核对发信记录 / Delivery status unconfirmed. Check provider records before resending.',
  NOTICE_SECRET_UNAVAILABLE: '通知链接签名服务暂未就绪，请联系系统管理员 / Notice signing service is temporarily unavailable.',
  PROGRESS_PAYMENT_DISABLED: getTransitionDeniedMessage('PROGRESS_PAYMENT_DISABLED', 'zh-CN'),
  TRANSITION_MANAGED_BY_FLOW: getTransitionDeniedMessage('TRANSITION_MANAGED_BY_FLOW', 'zh-CN'),
  [SELF_SERVE_PDF_ERROR]:
    '暂不支持导出 PDF / PDF export is unavailable.',
}

export class AdminApiError extends Error {
  readonly status: number
  readonly code?: string
  readonly conflicts?: CombinedPaymentConflict[]
  readonly data?: Record<string, unknown>
  readonly retryAfter?: string | null

  constructor(
    status: number,
    message: string,
    code?: string,
    conflicts?: CombinedPaymentConflict[],
    data?: Record<string, unknown>,
    retryAfter?: string | null
  ) {
    super(message)
    this.name = 'AdminApiError'
    this.status = status
    this.code = code
    this.conflicts = conflicts
    this.data = data
    this.retryAfter = retryAfter ?? null
  }
}

type UnauthorizedHandler = () => void
let unauthorizedHandler: UnauthorizedHandler | null = null

export function registerUnauthorizedHandler(handler: UnauthorizedHandler | null) {
  unauthorizedHandler = handler
}

type TransitionDeniedHandler = (code: TransitionDeniedErrorCode) => void
let transitionDeniedHandler: TransitionDeniedHandler | null = null

export function registerTransitionDeniedHandler(handler: TransitionDeniedHandler | null) {
  transitionDeniedHandler = handler
}

function qs(
  params: Record<string, string | number | boolean | string[] | undefined | null>
): string {
  const sp = new URLSearchParams()
  for (const [k, v] of Object.entries(params)) {
    if (v === undefined || v === null || v === '') continue
    if (Array.isArray(v)) {
      for (const item of v) {
        if (item !== undefined && item !== null && item !== '') {
          sp.append(k, String(item))
        }
      }
      continue
    }
    sp.set(k, String(v))
  }
  const s = sp.toString()
  return s ? `?${s}` : ''
}

function formatErrorMessage(
  status: number,
  code?: string,
  rawMessage?: string,
  conflicts?: CombinedPaymentConflict[]
): string {
  const conflictSuffix =
    Array.isArray(conflicts) && conflicts.length > 0
      ? ` (${conflicts.map(c => c.message || c.reason).join('; ')})`
      : ''
  if (code && isTransitionDeniedErrorCode(code)) {
    return `${CODE_MESSAGES[code]}${conflictSuffix}`
  }
  if (rawMessage && rawMessage.trim()) {
    return `${rawMessage.trim()}${conflictSuffix}`
  }
  if (code && CODE_MESSAGES[code]) {
    return `${CODE_MESSAGES[code]}${conflictSuffix}`
  }
  if (code) {
    return `${code}${conflictSuffix}`
  }
  return `Request failed (${status})${conflictSuffix}`
}

async function requestJson<T>(
  url: string,
  options: {
    method?: 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE'
    body?: Record<string, unknown>
    headers?: Record<string, string>
    signal?: AbortSignal
    skipAuthRedirect?: boolean
    fetchImpl?: typeof fetch
    strictJson?: boolean
  } = {}
): Promise<T> {
  const {
    method = 'GET',
    body,
    headers = {},
    signal,
    skipAuthRedirect = false,
    fetchImpl = fetch,
    strictJson = false,
  } = options
  const requestUrl = withBasePath(url)
  let res: Response
  try {
    res = await fetchImpl(requestUrl, {
      method,
      credentials: 'same-origin',
      cache: 'no-store',
      signal,
      headers: {
        ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
        ...headers,
      },
      body: body !== undefined ? JSON.stringify(body) : undefined,
    })
  } catch (err) {
    if (signal?.aborted || (err instanceof Error && err.name === 'AbortError')) {
      throw new AdminApiError(0, '请求已取消 / Request canceled.', 'UPLOAD_ABORTED')
    }
    throw new AdminApiError(
      0,
      '网络连接异常，请稍后重试 / Network request failed.',
      'NETWORK_ERROR'
    )
  }

  let text: string
  try {
    text = await res.text()
  } catch (err) {
    if (signal?.aborted || (err instanceof Error && err.name === 'AbortError')) {
      throw new AdminApiError(0, '请求已取消 / Request canceled.', 'UPLOAD_ABORTED')
    }
    throw new AdminApiError(
      0,
      '网络连接中断，请重试 / Network connection interrupted.',
      'NETWORK_ERROR'
    )
  }

  let parsed: Record<string, unknown> = {}
  let jsonValid = true
  if (text) {
    try {
      const rawParsed: unknown = JSON.parse(text)
      if (rawParsed && typeof rawParsed === 'object' && !Array.isArray(rawParsed)) {
        parsed = rawParsed as Record<string, unknown>
      } else {
        jsonValid = false
      }
    } catch {
      jsonValid = false
      parsed = { message: text }
    }
  } else if (strictJson) {
    jsonValid = false
  }

  if (!res.ok) {
    const code = typeof parsed.code === 'string' ? parsed.code : undefined
    const rawMsg = typeof parsed.message === 'string' ? parsed.message : undefined
    const conflicts = Array.isArray(parsed.conflicts)
      ? (parsed.conflicts as CombinedPaymentConflict[])
      : undefined
    const retryAfter = res.headers.get('retry-after')?.trim() || null
    if (res.status === 401 && !skipAuthRedirect && stripBasePath(url).startsWith('/api/admin/')) {
      unauthorizedHandler?.()
    }
    if (res.status === 403 && isTransitionDeniedErrorCode(code)) {
      transitionDeniedHandler?.(code)
    }
    throw new AdminApiError(
      res.status,
      formatErrorMessage(res.status, code, rawMsg, conflicts),
      code,
      conflicts,
      parsed,
      retryAfter
    )
  }
  if (strictJson && !jsonValid) {
    throw new AdminApiError(
      502,
      '上传服务响应异常，请重试 / Upload service returned an unexpected response.',
      'INVALID_UPLOAD_RESPONSE'
    )
  }
  return parsed as T
}

export const adminApi = {
  // Order Progress Queue & Links (Item 514 / Item 642 / Item 648)
  getOrderProgressQueue(
    params: AdminOrderProgressQueueRequest = {},
    signal?: AbortSignal
  ): Promise<AdminOrderProgressQueueResponse> {
    return requestJson<AdminOrderProgressQueueResponse>(
      `/api/admin/order-progress-queue${qs({
        status: params.status,
        bucket: params.bucket,
        q: params.q?.trim() || undefined,
        limit: params.limit,
        offset: params.offset,
      })}`,
      { signal }
    )
  },
  dismissOrderProgressQueueItem(
    orderId: string
  ): Promise<AdminOrderProgressDismissResponse> {
    return requestJson<AdminOrderProgressDismissResponse>(
      `/api/admin/order-progress-queue/${encodeURIComponent(orderId)}/dismiss`,
      {
        method: 'POST',
        body: {},
      }
    )
  },
  searchOrderProgressCustomers(
    q: string,
    signal?: AbortSignal
  ): Promise<AdminOrderProgressSearchResponse> {
    return requestJson<AdminOrderProgressSearchResponse>(
      `/api/admin/order-progress-links/customers/search${qs({ q })}`,
      { signal }
    )
  },
  getOrderProgressCustomerOrders(
    customerNo: string,
    signal?: AbortSignal
  ): Promise<AdminOrderProgressOrdersResponse> {
    return requestJson<AdminOrderProgressOrdersResponse>(
      `/api/admin/order-progress-links/orders${qs({ customer_no: customerNo })}`,
      { signal }
    )
  },
  listOrderProgressLinks(
    params: AdminOrderProgressListRequest = {},
    signal?: AbortSignal
  ): Promise<AdminOrderProgressListResponse> {
    return requestJson<AdminOrderProgressListResponse>(
      `/api/admin/order-progress-links${qs({
        limit: params.limit ?? 20,
        offset: params.offset ?? 0,
        customer_no: params.customer_no?.trim() || undefined,
        status: params.status,
        q: params.q?.trim() || undefined,
      })}`,
      { signal }
    )
  },
  createOrderProgressLink(
    body: AdminOrderProgressCreateRequest
  ): Promise<AdminOrderProgressCreateResponse> {
    return requestJson<AdminOrderProgressCreateResponse>(
      '/api/admin/order-progress-links',
      {
        method: 'POST',
        body: body as unknown as Record<string, unknown>,
      }
    )
  },
  revokeOrderProgressLink(id: string): Promise<AdminOrderProgressRevokeResponse> {
    return requestJson<AdminOrderProgressRevokeResponse>(
      `/api/admin/order-progress-links/${encodeURIComponent(id)}/revoke`,
      {
        method: 'POST',
        body: {},
      }
    )
  },

  // Short Links (Item 642)
  listShortLinks(
    params: AdminShortLinkListRequest = {},
    signal?: AbortSignal
  ): Promise<AdminShortLinkListResponse> {
    return requestJson<AdminShortLinkListResponse>(
      `/api/admin/short-links${qs({
        namespace: params.namespace,
        status: params.status,
        q: params.q,
        limit: params.limit ?? 20,
        offset: params.offset ?? 0,
      })}`,
      { signal }
    )
  },
  createShortLink(
    body: AdminShortLinkCreateRequest
  ): Promise<AdminShortLinkCreateResponse> {
    return requestJson<AdminShortLinkCreateResponse>('/api/admin/short-links', {
      method: 'POST',
      body: body as unknown as Record<string, unknown>,
    })
  },
  revokeShortLink(
    namespace: ShortLinkNamespace,
    code: string
  ): Promise<AdminShortLinkRevokeResponse> {
    return requestJson<AdminShortLinkRevokeResponse>(
      `/api/admin/short-links/${encodeURIComponent(namespace)}/${encodeURIComponent(code)}/revoke`,
      {
        method: 'POST',
        body: {},
      }
    )
  },


  // Auth BFF
  getSession(signal?: AbortSignal): Promise<StaffSession> {
    return requestJson<StaffSession>('/api/auth/session', { signal, skipAuthRedirect: true })
  },
  getIamConfig(signal?: AbortSignal): Promise<StaffIamPublicConfig> {
    return requestJson<StaffIamPublicConfig>('/api/auth/iam-config', {
      signal,
      skipAuthRedirect: true,
    })
  },
  login(email: string, password: string): Promise<StaffSession> {
    return requestJson<StaffSession>('/api/auth/login', {
      method: 'POST',
      body: { email, password },
      skipAuthRedirect: true,
    })
  },
  logout(): Promise<StaffLogoutResponse> {
    return requestJson<StaffLogoutResponse>('/api/auth/logout', {
      method: 'POST',
      skipAuthRedirect: true,
    })
  },

  // Custom Orders & Workbench
  getCustomContext(signal?: AbortSignal): Promise<WorkbenchContext> {
    return requestJson<WorkbenchContext>('/api/admin/custom-orders/context', { signal })
  },
  listCustomOrders(
    params: {
      customer_id?: string
      customer_email?: string
      status?: CustomOrderDbStatus
      limit?: number
      offset?: number
    } = {},
    signal?: AbortSignal
  ): Promise<{ orders: CustomOrderRecord[]; count: number; limit: number; offset: number }> {
    return requestJson(`/api/admin/custom-orders${qs(params)}`, { signal })
  },
  getCustomOrderDetail(id: string, signal?: AbortSignal): Promise<CustomOrderDetailResponse> {
    return requestJson(`/api/admin/custom-orders/${encodeURIComponent(id)}`, { signal })
  },
  createCustomDraft(body: {
    customer_email: string
    customer_id?: string
    title: string
    estimated_product_total_cents: number
    shipping_fee_cents?: number
    intended_deposit_cents?: number
    sku?: string
    specs?: CustomOrderSpecs
    note?: string
  }): Promise<CustomOrderRecord & { intended_deposit_cents?: number | null }> {
    return requestJson('/api/admin/custom-orders', { method: 'POST', body })
  },
  updateCustomOrderSpecs(
    id: string,
    body: {
      expected_version: number
      specs: CustomOrderSpecs
      note?: string | null
    }
  ): Promise<CustomOrderRecord> {
    return requestJson(`/api/admin/custom-orders/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      body,
    })
  },
  advanceCustomStage(
    id: string,
    body: {
      expected_version: number
      target_stage_no: FulfillmentStageNo
      override_reason?: string
      approval_ref?: string
    }
  ): Promise<Record<string, unknown>> {
    return requestJson(`/api/admin/custom-orders/${encodeURIComponent(id)}/advance-stage`, {
      method: 'POST',
      body,
    })
  },
  addCustomArtifact(
    id: string,
    body: {
      expected_version: number
      stage_no: FulfillmentStageNo
      kind: ArtifactKind
      title: string
      media_urls: string[]
      notes?: string
      review?: {
        decision: ArtifactReviewDecision
        evidence_note?: string
        crm_message_ref?: string
      }
    }
  ): Promise<Record<string, unknown>> {
    return requestJson(`/api/admin/custom-orders/${encodeURIComponent(id)}/artifacts`, {
      method: 'POST',
      body,
    })
  },
  reviewCustomArtifact(
    id: string,
    artifactId: string,
    body: { decision: ArtifactReviewDecision; review_note: string }
  ): Promise<CustomOrderDetailResponse> {
    return requestJson(
      `/api/admin/custom-orders/${encodeURIComponent(id)}/artifacts/${encodeURIComponent(artifactId)}/review`,
      { method: 'POST', body }
    )
  },
  reviseCustomQuote(
    id: string,
    body: {
      expected_version: number
      new_product_total_cents: number
      new_shipping_fee_cents?: number
      revision_reason: string
      customer_acknowledged: boolean
      crm_message_ref?: string
    }
  ): Promise<{
    revision?: { customer_acknowledged?: boolean; revision_no?: number }
    delta_grand_total_cents?: number
  }> {
    return requestJson(`/api/admin/custom-orders/${encodeURIComponent(id)}/quote-revisions`, {
      method: 'POST',
      body,
    })
  },
  shipCustomOrder(
    id: string,
    body: {
      expected_version?: number
      shipping_carrier: string
      tracking_number: string
      tracking_url?: string | null
      shipping_note?: string
      force_ship_with_unpaid_shipping_bill?: boolean
      force_ship_reason?: string
    }
  ): Promise<{ order: CustomOrderRecord }> {
    return requestJson(`/api/admin/custom-orders/${encodeURIComponent(id)}/ship`, {
      method: 'POST',
      body,
    })
  },
  completeCustomOrder(
    id: string,
    body: { expected_version?: number; completion_note?: string } = {}
  ): Promise<{ order: CustomOrderRecord }> {
    return requestJson(`/api/admin/custom-orders/${encodeURIComponent(id)}/complete`, {
      method: 'POST',
      body,
    })
  },

  // Order Center (Unified Standard + Custom) & Native Medusa Order Detail
  listOrderCenterOrders(
    params: {
      view?: 'page'
      order_kind?: 'standard' | 'custom' | 'invoice'
      source?: string
      order_status?: string
      payment_status?: string
      fulfillment_status?: string
      q?: string
      limit?: number
      offset?: number
    } = {},
    signal?: AbortSignal
  ): Promise<OrderCenterListResponse> {
    return requestJson(`/api/admin/order-center/orders${qs(params)}`, { signal })
  },
  async getOrderCenterDetail(id: string, signal?: AbortSignal): Promise<OrderCenterDetail> {
    const res = await requestJson<{ order?: OrderCenterDetail }>(
      `/api/admin/order-center/orders/${encodeURIComponent(id)}`,
      { signal }
    )
    if (!res?.order || res.order.order_id !== id) {
      throw new AdminApiError(502, 'Order detail response mismatch', 'INVALID_ORDER_RESPONSE')
    }
    return res.order
  },
  async getNativeOrder(id: string, signal?: AbortSignal): Promise<NativeMedusaOrderRecord> {
    const res = await requestJson<{ order?: NativeMedusaOrderRecord }>(
      `/api/admin/orders/${encodeURIComponent(id)}`,
      { signal }
    )
    if (!res?.order || res.order.id !== id) {
      throw new AdminApiError(502, 'Native order detail mismatch', 'INVALID_ORDER_RESPONSE')
    }
    return res.order
  },

  // Payment Cards
  listPaymentCards(
    params: {
      customer_id?: string
      customer_email?: string
      status?: 'open' | 'paid' | 'cancelled' | 'expired'
      limit?: number
      offset?: number
    } = {},
    signal?: AbortSignal
  ): Promise<{ payment_cards: AdminPaymentCard[]; count: number; limit: number; offset: number }> {
    return requestJson(`/api/admin/payment-cards${qs(params)}`, { signal })
  },
  createPaymentCard(body: {
    customer_email?: string
    customer_id?: string
    currency_code?: string
    expires_at?: string
    request_ocean_limit_exemption?: boolean
    items: Array<
      | {
          item_type?: 'custom_order'
          target_type?: 'custom_draft' | 'custom_order'
          custom_order_id: string
          suggested_amount_cents: number
          item_kind: Exclude<PaymentCardItemKind, 'shipping_fee_bill'>
          allow_customer_deselect: boolean
          label?: string
        }
      | {
          item_type?: 'shipping_fee_bill'
          shipping_fee_bill_id: string
          allow_customer_deselect?: boolean
          label?: string
        }
    >
  }): Promise<AdminPaymentCard> {
    return requestJson('/api/admin/payment-cards', { method: 'POST', body })
  },

  // Shipping Fee Bills
  listShippingFeeBills(
    params: {
      q?: string
      status?: ShippingFeeBillStatus
      source_order_type?: ShippingFeeBillSourceOrderType
      source_order_id?: string
      source_order_no?: string
      customer_email?: string
      limit?: number
      offset?: number
    } = {},
    signal?: AbortSignal
  ): Promise<{ bills: ShippingFeeBillDTO[]; count: number; limit: number; offset: number }> {
    return requestJson(`/api/admin/shipping-fee-bills${qs(params)}`, { signal })
  },
  getShippingFeeBill(id: string, signal?: AbortSignal): Promise<{ bill: ShippingFeeBillDTO }> {
    return requestJson(`/api/admin/shipping-fee-bills/${encodeURIComponent(id)}`, { signal })
  },
  createShippingFeeBill(
    body: CreateShippingFeeBillInput
  ): Promise<{ bill: ShippingFeeBillDTO }> {
    return requestJson('/api/admin/shipping-fee-bills', {
      method: 'POST',
      body: body as unknown as Record<string, unknown>,
    })
  },
  cancelShippingFeeBill(
    id: string,
    body: { reason: string }
  ): Promise<{ bill: ShippingFeeBillDTO }> {
    return requestJson(`/api/admin/shipping-fee-bills/${encodeURIComponent(id)}/cancel`, {
      method: 'POST',
      body,
    })
  },
  refundShippingFeeBill(
    id: string,
    body: {
      amount_cents: number
      reason: string
      idempotency_key: string
      provider_refund_id?: string
    }
  ): Promise<{ bill: ShippingFeeBillDTO; refund: ShippingFeeBillRefundDTO }> {
    return requestJson(`/api/admin/shipping-fee-bills/${encodeURIComponent(id)}/refund`, {
      method: 'POST',
      body,
    })
  },

  // Manual Invoices
  listManualInvoices(
    params: {
      search?: string
      limit?: number
      offset?: number
      date?: string
      paid_only?: boolean
    } = {},
    signal?: AbortSignal
  ): Promise<ManualInvoiceListResponse> {
    return requestJson(
      `/api/admin/invoices${qs({
        search: params.search,
        limit: params.limit,
        offset: params.offset,
        date: params.date,
        paid_only: params.paid_only ? 'true' : undefined,
      })}`,
      { signal }
    )
  },
  createManualInvoice(
    body: {
      items: ManualInvoiceItem[]
      email?: string
      note?: string
      currency_code?: 'usd'
      target_order_id?: string | null
    },
    idempotencyKey: string
  ): Promise<{ invoice: LegacyInvoiceRecord }> {
    return requestJson('/api/admin/invoices', {
      method: 'POST',
      body: body as unknown as Record<string, unknown>,
      headers: { 'Idempotency-Key': idempotencyKey },
    })
  },
  getManualInvoiceDetail(
    number: string | number,
    signal?: AbortSignal
  ): Promise<ManualInvoiceDetailResponse> {
    return requestJson(`/api/admin/invoices/${encodeURIComponent(String(number))}`, { signal })
  },
  updateManualInvoiceContact(
    number: string | number,
    body: { email: string; note: string; contact_version: number }
  ): Promise<{ invoice: LegacyInvoiceRecord }> {
    return requestJson(`/api/admin/invoices/${encodeURIComponent(String(number))}`, {
      method: 'POST',
      body,
    })
  },
  resendManualInvoiceEmail(
    number: string | number,
    idempotencyKey: string
  ): Promise<{ invoice: LegacyInvoiceRecord; queued: boolean }> {
    return requestJson(`/api/admin/invoices/${encodeURIComponent(String(number))}/resend`, {
      method: 'POST',
      body: {},
      headers: { 'Idempotency-Key': idempotencyKey },
    })
  },
  voidManualInvoice(number: string | number): Promise<{ invoice: LegacyInvoiceRecord }> {
    return requestJson(`/api/admin/invoices/${encodeURIComponent(String(number))}/void`, {
      method: 'POST',
      body: {},
    })
  },
  updateManualInvoicePaymentPolicy(
    number: string | number,
    noOceanLimit: boolean
  ): Promise<{ invoice: LegacyInvoiceRecord }> {
    return requestJson(`/api/admin/invoices/${encodeURIComponent(String(number))}/payment-policy`, {
      method: 'POST',
      body: { no_ocean_limit: noOceanLimit },
    })
  },

  // Unified Payment Bills (Read-Only Medusa + Legacy Woo Aggregation & PDF Export)
  listPaymentBills(
    query: PaymentBillsQuery = {},
    signal?: AbortSignal
  ): Promise<PaymentBillsListResponse> {
    return requestJson<PaymentBillsListResponse>(
      `/api/admin/payment-bills${qs({
        q: query.q,
        status: query.status,
        risk: query.risk,
        source: query.source,
        origin: query.origin,
        gateway: query.gateway,
        date_preset: query.date_preset,
        paid_from: query.paid_from,
        paid_to: query.paid_to,
        sort: query.sort,
        limit: query.limit,
        offset: query.offset,
      })}`,
      { signal }
    )
  },
  getPaymentBillDetail(
    source: PaymentBillSource,
    ref: string,
    options: { audit_before?: string; signal?: AbortSignal } = {}
  ): Promise<PaymentBillDetail> {
    return requestJson<PaymentBillDetail>(
      `/api/admin/payment-bills/${encodeURIComponent(source)}/${encodeURIComponent(ref)}${qs({
        audit_before: options.audit_before,
      })}`,
      { signal: options.signal }
    )
  },
  getPaymentBillDetailById(
    idOrBillKey: string,
    options: { signal?: AbortSignal } = {}
  ): Promise<PaymentBillDetail> {
    return requestJson<PaymentBillDetail>(
      `/api/admin/payment-bills/${encodeURIComponent(idOrBillKey)}`,
      { signal: options.signal }
    )
  },
  async exportPaymentBillsPdf(items: PaymentBillRef[], signal?: AbortSignal): Promise<Blob> {
    const requestUrl = withBasePath('/api/admin/payment-bills/pdf')
    const res = await fetch(requestUrl, {
      method: 'POST',
      credentials: 'same-origin',
      cache: 'no-store',
      signal,
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/pdf',
      },
      body: JSON.stringify({
        items: items.map(({ source, ref }) => ({ source, ref })),
      }),
    })
    if (!res.ok) {
      if (res.status === 401) {
        unauthorizedHandler?.()
      }
      const text = await res.text().catch(() => '')
      let parsed: Record<string, unknown> = {}
      if (text) {
        try {
          parsed = JSON.parse(text) as Record<string, unknown>
        } catch {
          parsed = { message: text }
        }
      }
      const code = typeof parsed.code === 'string' ? parsed.code : undefined
      const rawMsg = typeof parsed.message === 'string' ? parsed.message : undefined
      throw new AdminApiError(res.status, formatErrorMessage(res.status, code, rawMsg), code, undefined, parsed)
    }
    return res.blob()
  },
  cancelPaymentCard(id: string): Promise<AdminPaymentCard> {
    return requestJson(`/api/admin/payment-cards/${encodeURIComponent(id)}/cancel`, {
      method: 'POST',
      body: {},
    })
  },

  // Customer Profiles (Multi-Email Identities & Customer Merge)
  listCustomerProfiles(
    params: AdminCustomerProfileQuery = {},
    signal?: AbortSignal
  ): Promise<AdminCustomerProfileListResponse> {
    return requestJson<AdminCustomerProfileListResponse>(
      `/api/admin/customer-profiles${qs({
        q: params.q,
        status: params.status,
        limit: params.limit,
        offset: params.offset,
      })}`,
      { signal }
    )
  },
  getCustomerProfileDetail(
    customerNo: string,
    signal?: AbortSignal
  ): Promise<AdminCustomerProfileDetailResponse> {
    return requestJson<AdminCustomerProfileDetailResponse>(
      `/api/admin/customer-profiles/${encodeURIComponent(customerNo)}`,
      { signal }
    )
  },
  createCustomerProfile(
    body: AdminCustomerProfileCreateRequest
  ): Promise<AdminCustomerProfileMutationResponse> {
    return requestJson<AdminCustomerProfileMutationResponse>('/api/admin/customer-profiles', {
      method: 'POST',
      body: body as unknown as Record<string, unknown>,
    })
  },
  updateCustomerProfile(
    customerNo: string,
    body: AdminCustomerProfileUpdateRequest
  ): Promise<AdminCustomerProfileMutationResponse> {
    return requestJson<AdminCustomerProfileMutationResponse>(
      `/api/admin/customer-profiles/${encodeURIComponent(customerNo)}`,
      {
        method: 'PATCH',
        body: body as unknown as Record<string, unknown>,
      }
    )
  },
  addCustomerProfileIdentity(
    customerNo: string,
    body: AdminCustomerIdentityAddRequest
  ): Promise<AdminCustomerIdentityResponse> {
    return requestJson<AdminCustomerIdentityResponse>(
      `/api/admin/customer-profiles/${encodeURIComponent(customerNo)}/identities`,
      {
        method: 'POST',
        body: body as unknown as Record<string, unknown>,
      }
    )
  },
  revokeCustomerProfileIdentity(
    customerNo: string,
    identityId: string,
    body: AdminCustomerIdentityRevokeRequest
  ): Promise<AdminCustomerIdentityResponse> {
    return requestJson<AdminCustomerIdentityResponse>(
      `/api/admin/customer-profiles/${encodeURIComponent(customerNo)}/identities/${encodeURIComponent(identityId)}/revoke`,
      {
        method: 'POST',
        body: body as unknown as Record<string, unknown>,
      }
    )
  },
  previewCustomerProfilesMerge(
    body: AdminCustomerMergePreviewRequest,
    signal?: AbortSignal
  ): Promise<AdminCustomerMergePreviewResponse> {
    return requestJson<AdminCustomerMergePreviewResponse>(
      '/api/admin/customer-profiles/merge/preview',
      {
        method: 'POST',
        body: body as unknown as Record<string, unknown>,
        signal,
      }
    )
  },
  mergeCustomerProfiles(
    body: AdminCustomerMergeRequest
  ): Promise<AdminCustomerMergeResponse> {
    return requestJson<AdminCustomerMergeResponse>('/api/admin/customer-profiles/merge', {
      method: 'POST',
      body: body as unknown as Record<string, unknown>,
    })
  },

  // Customers & Products
  searchCustomerTools(
    params: CustomerSearchQuery = {},
    signal?: AbortSignal
  ): Promise<CustomerSearchResponse> {
    return requestJson<CustomerSearchResponse>(
      `/api/admin/customer-tools/search${qs({
        q: params.q,
        limit: params.limit,
        offset: params.offset,
      })}`,
      { signal }
    )
  },
  createStorefrontPreviewCode(
    customerId: string,
    signal?: AbortSignal
  ): Promise<StorefrontPreviewCodeResponse> {
    return requestJson<StorefrontPreviewCodeResponse>(
      '/api/admin/customer-tools/preview-codes',
      {
        method: 'POST',
        body: { customer_id: customerId },
        signal,
      }
    )
  },

  // Unified Product Orders (CD)
  listUnifiedOrders(
    params: AdminUnifiedOrderQuery = {},
    signal?: AbortSignal
  ): Promise<AdminUnifiedOrderListResponse> {
    return requestJson<AdminUnifiedOrderListResponse>(
      `/api/admin/unified-orders${qs({
        q: params.q,
        order_no: params.order_no,
        legacy_order_no: params.legacy_order_no,
        customer_no: params.customer_no,
        customer_profile_id: params.customer_profile_id,
        email: params.email,
        status: params.status,
        origin: params.origin,
        fulfillment_mode: params.fulfillment_mode,
        limit: params.limit,
        offset: params.offset,
      })}`,
      { signal }
    )
  },
  getUnifiedOrderDetail(
    id: string,
    signal?: AbortSignal
  ): Promise<AdminUnifiedOrderDetailResponse> {
    return requestJson<AdminUnifiedOrderDetailResponse>(
      `/api/admin/unified-orders/${encodeURIComponent(id)}`,
      { signal }
    )
  },
  createUnifiedOrder(
    body: AdminUnifiedOrderCreateRequest
  ): Promise<AdminUnifiedOrderResponse> {
    return requestJson<AdminUnifiedOrderResponse>('/api/admin/unified-orders', {
      method: 'POST',
      body: body as unknown as Record<string, unknown>,
    })
  },
  updateUnifiedOrderPricing(
    id: string,
    body: AdminUnifiedOrderPricingRequest
  ): Promise<AdminUnifiedOrderResponse> {
    return requestJson<AdminUnifiedOrderResponse>(
      `/api/admin/unified-orders/${encodeURIComponent(id)}/pricing`,
      {
        method: 'PATCH',
        body: body as unknown as Record<string, unknown>,
      }
    )
  },
  updateUnifiedOrderMilestones(
    id: string,
    body: AdminUnifiedOrderMilestonesRequest
  ): Promise<AdminUnifiedOrderResponse> {
    return requestJson<AdminUnifiedOrderResponse>(
      `/api/admin/unified-orders/${encodeURIComponent(id)}/milestones`,
      {
        method: 'PATCH',
        body: body as unknown as Record<string, unknown>,
      }
    )
  },
  claimUnifiedOrderPaymentLinks(
    body: PaymentLinkClaimRequest,
    idempotencyKey: string
  ): Promise<PaymentLinkClaimResponse> {
    return requestJson<PaymentLinkClaimResponse>('/api/admin/unified-orders/payment-links/claim', {
      method: 'POST',
      headers: { 'Idempotency-Key': idempotencyKey },
      body: body as unknown as Record<string, unknown>,
    })
  },
  searchUnifiedOrderProducts(
    params: { q?: string; limit?: number } = {},
    signal?: AbortSignal
  ): Promise<AdminOrderProductSearchResponse> {
    return requestJson<AdminOrderProductSearchResponse>(
      `/api/admin/unified-orders/products${qs({
        q: params.q,
        limit: params.limit,
      })}`,
      { signal }
    )
  },
  recordUnifiedOrderManualRefund(
    id: string,
    body: ManualRefundRequest
  ): Promise<ManualRefundResponse> {
    return requestJson<ManualRefundResponse>(
      `/api/admin/unified-orders/${encodeURIComponent(id)}/manual-refunds`,
      {
        method: 'POST',
        body: body as unknown as Record<string, unknown>,
      }
    )
  },
  createUnifiedOrderStageMediaVersion(
    id: string,
    body: OrderStageMediaVersionRequest
  ): Promise<OrderStageMediaVersionResponse> {
    return requestJson<OrderStageMediaVersionResponse>(
      `/api/admin/unified-orders/${encodeURIComponent(id)}/stage-media/versions`,
      {
        method: 'POST',
        body: body as unknown as Record<string, unknown>,
        strictJson: true,
      }
    )
  },
  presignUnifiedOrderStageMediaUpload(
    id: string,
    body: OrderStageMediaPresignRequest,
    signal?: AbortSignal
  ): Promise<OrderStageMediaPresignResponse> {
    return requestJson<OrderStageMediaPresignResponse>(
      `/api/admin/unified-orders/${encodeURIComponent(id)}/stage-media/presign`,
      {
        method: 'POST',
        body: body as unknown as Record<string, unknown>,
        signal,
        strictJson: true,
      }
    )
  },
  commitUnifiedOrderStageMedia(
    id: string,
    body: OrderStageMediaCommitRequest,
    signal?: AbortSignal
  ): Promise<OrderStageMediaResponse> {
    return requestJson<OrderStageMediaResponse>(
      `/api/admin/unified-orders/${encodeURIComponent(id)}/stage-media`,
      {
        method: 'POST',
        body: body as unknown as Record<string, unknown>,
        signal,
        strictJson: true,
      }
    )
  },
  deleteUnifiedOrderStageMedia(id: string, mediaId: string): Promise<OrderStageMediaResponse> {
    return requestJson<OrderStageMediaResponse>(
      `/api/admin/unified-orders/${encodeURIComponent(id)}/stage-media/${encodeURIComponent(mediaId)}`,
      { method: 'DELETE', strictJson: true }
    )
  },
  updateUnifiedOrderStageMediaVisibility(
    id: string,
    mediaId: string,
    body: OrderStageMediaVisibilityRequest
  ): Promise<OrderStageMediaResponse> {
    return requestJson<OrderStageMediaResponse>(
      `/api/admin/unified-orders/${encodeURIComponent(id)}/stage-media/${encodeURIComponent(mediaId)}`,
      {
        method: 'PATCH',
        body: body as unknown as Record<string, unknown>,
        strictJson: true,
      }
    )
  },
  updateUnifiedOrderStageMediaVersionVisibility(
    id: string,
    body: OrderStageMediaVersionVisibilityRequest
  ): Promise<OrderStageMediaVersionVisibilityResponse> {
    return requestJson<OrderStageMediaVersionVisibilityResponse>(
      `/api/admin/unified-orders/${encodeURIComponent(id)}/stage-media/versions/visibility`,
      {
        method: 'PATCH',
        body: body as unknown as Record<string, unknown>,
        strictJson: true,
      }
    )
  },
  getUnifiedOrderProgressNotices(
    id: string,
    signal?: AbortSignal
  ): Promise<AdminOrderProgressNoticesResponse> {
    return requestJson<AdminOrderProgressNoticesResponse>(
      `/api/admin/unified-orders/${encodeURIComponent(id)}/progress-notices`,
      { signal, strictJson: true }
    )
  },
  sendUnifiedOrderProgressNotice(
    id: string,
    body: AdminOrderProgressNoticeRequest
  ): Promise<StageNoticeSubmitResponse> {
    return requestJson<StageNoticeSubmitResponse>(
      `/api/admin/unified-orders/${encodeURIComponent(id)}/progress-notices`,
      {
        method: 'POST',
        body: body as unknown as Record<string, unknown>,
        strictJson: true,
      }
    )
  },
  previewUnifiedOrderProgressNoticeBatch(
    orderIds: string[],
    signal?: AbortSignal
  ): Promise<StageBatchPreviewResponse> {
    return requestJson<StageBatchPreviewResponse>(
      '/api/admin/unified-orders/progress-notices/batch/preview',
      {
        method: 'POST',
        body: { order_ids: orderIds },
        signal,
        strictJson: true,
      }
    )
  },
  sendUnifiedOrderProgressNoticeBatch(
    body: StageBatchRequest
  ): Promise<StageBatchResponse> {
    return requestJson<StageBatchResponse>(
      '/api/admin/unified-orders/progress-notices/batch',
      {
        method: 'POST',
        body: body as unknown as Record<string, unknown>,
        strictJson: true,
      }
    )
  },
  getUnifiedOrderProgressNoticeBatch(
    batchId: string,
    signal?: AbortSignal
  ): Promise<StageBatchResponse> {
    return requestJson<StageBatchResponse>(
      `/api/admin/unified-orders/progress-notices/batches/${encodeURIComponent(batchId)}`,
      { signal, strictJson: true }
    )
  },
  issueUnifiedOrderProgressNoticeBatchLink(
    batchId: string
  ): Promise<StageBatchLinkResponse> {
    return requestJson<StageBatchLinkResponse>(
      `/api/admin/unified-orders/progress-notices/batches/${encodeURIComponent(batchId)}/notice-link`,
      {
        method: 'POST',
        body: {},
        strictJson: true,
      }
    )
  },
  retryUnifiedOrderProgressNoticeEmail(
    emailDeliveryId: string
  ): Promise<{ id: string; status: 'queued' }> {
    return requestJson<{ id: string; status: 'queued' }>(
      `/api/admin/unified-orders/progress-notice-emails/${encodeURIComponent(emailDeliveryId)}/retry`,
      {
        method: 'POST',
        body: {},
        strictJson: true,
      }
    )
  },
  retryUnifiedOrderProgressNotice(
    id: string,
    deliveryId: string
  ): Promise<AdminOrderProgressNoticeRetryResponse> {
    return requestJson<AdminOrderProgressNoticeRetryResponse>(
      `/api/admin/unified-orders/${encodeURIComponent(id)}/progress-notices/${encodeURIComponent(deliveryId)}/retry`,
      {
        method: 'POST',
        body: {},
        strictJson: true,
      }
    )
  },
  issueUnifiedOrderProgressNoticeLink(
    id: string,
    deliveryId: string
  ): Promise<AdminOrderProgressNoticeLinkResponse> {
    return requestJson<AdminOrderProgressNoticeLinkResponse>(
      `/api/admin/unified-orders/${encodeURIComponent(id)}/progress-notices/${encodeURIComponent(deliveryId)}/notice-link`,
      {
        method: 'POST',
        body: {},
        strictJson: true,
      }
    )
  },
  listCustomers(
    params: { q?: string; limit?: number; offset?: number; fields?: string } = {},
    signal?: AbortSignal
  ): Promise<{ customers: AdminCustomerSummary[]; count?: number; limit?: number; offset?: number }> {
    return requestJson(
      `/api/admin/customers${qs({
        q: params.q,
        limit: params.limit ?? 15,
        offset: params.offset,
        fields: params.fields,
      })}`,
      { signal }
    )
  },
  async getCustomer(id: string, signal?: AbortSignal): Promise<AdminCustomerSummary> {
    const res = await requestJson<{ customer?: AdminCustomerSummary }>(
      `/api/admin/customers/${encodeURIComponent(id)}${qs({ fields: '*addresses' })}`,
      { signal }
    )
    if (!res?.customer || res.customer.id !== id) {
      throw new AdminApiError(502, 'Customer detail response mismatch', 'INVALID_CUSTOMER_RESPONSE')
    }
    return res.customer
  },
  async updateCustomer(
    id: string,
    body: { first_name?: string | null; last_name?: string | null; phone?: string | null }
  ): Promise<AdminCustomerSummary> {
    const res = await requestJson<{ customer?: AdminCustomerSummary }>(
      `/api/admin/customers/${encodeURIComponent(id)}`,
      { method: 'POST', body }
    )
    if (!res?.customer) {
      throw new AdminApiError(502, 'Customer update response mismatch', 'INVALID_CUSTOMER_RESPONSE')
    }
    return res.customer
  },
  listNativeOrders(
    params: { customer_id?: string; limit?: number; offset?: number; fields?: string } = {},
    signal?: AbortSignal
  ): Promise<{ orders: NativeMedusaOrderRecord[]; count?: number; limit?: number; offset?: number }> {
    return requestJson(
      `/api/admin/orders${qs({
        customer_id: params.customer_id,
        limit: params.limit ?? 20,
        offset: params.offset,
        fields: params.fields ?? 'id,display_id,status,total,currency_code,created_at',
      })}`,
      { signal }
    )
  },

  listProducts(
    params: {
      q?: string
      status?: string | string[]
      category_id?: string
      limit?: number
      offset?: number
      fields?: string
    } = {},
    signal?: AbortSignal
  ): Promise<{ products: AdminProductSummary[]; count?: number; limit?: number; offset?: number }> {
    const statusArray = Array.isArray(params.status)
      ? params.status.filter(Boolean)
      : params.status
        ? [params.status]
        : undefined
    return requestJson(
      `/api/admin/products${qs({
        q: params.q,
        'status[]': statusArray,
        category_id: params.category_id,
        limit: params.limit ?? 20,
        offset: params.offset,
        fields:
          params.fields ??
          'id,title,subtitle,handle,status,thumbnail,*categories,*tags,*variants,*variants.prices,+metadata,created_at,updated_at',
      })}`,
      { signal }
    )
  },
  async getProduct(id: string, signal?: AbortSignal): Promise<AdminProductSummary> {
    const res = await requestJson<{ product?: AdminProductSummary }>(
      `/api/admin/products/${encodeURIComponent(id)}${qs({
        fields: '*categories,*tags,*images,*variants,*variants.prices,+metadata',
      })}`,
      { signal }
    )
    if (!res?.product || res.product.id !== id) {
      throw new AdminApiError(502, 'Product detail response mismatch', 'INVALID_PRODUCT_RESPONSE')
    }
    return res.product
  },
  async createProduct(body: Record<string, unknown>): Promise<AdminProductSummary> {
    const res = await requestJson<{ product?: AdminProductSummary }>('/api/admin/products', {
      method: 'POST',
      body,
    })
    if (!res?.product) {
      throw new AdminApiError(502, 'Product create response mismatch', 'INVALID_PRODUCT_RESPONSE')
    }
    return res.product
  },
  async updateProduct(id: string, body: Record<string, unknown>): Promise<AdminProductSummary> {
    const res = await requestJson<{ product?: AdminProductSummary }>(
      `/api/admin/products/${encodeURIComponent(id)}`,
      { method: 'POST', body }
    )
    if (!res?.product) {
      throw new AdminApiError(502, 'Product update response mismatch', 'INVALID_PRODUCT_RESPONSE')
    }
    return res.product
  },
  async updateProductPublishStatus(
    productId: string,
    status: StaffProductStatus,
    options?: { signal?: AbortSignal; fetchImpl?: typeof fetch }
  ): Promise<StaffProductStatusResult> {
    const cleanId = productId.trim()
    if (!/^prod_[\w-]{1,80}$/.test(cleanId)) {
      throw new AdminApiError(
        400,
        '商品编号无效 / Invalid product ID.',
        'INVALID_PRODUCT_STATUS_REQUEST'
      )
    }
    if (status !== 'published' && status !== 'draft') {
      throw new AdminApiError(
        400,
        '仅支持切换为已上架或草稿 / Only published or draft status is allowed.',
        'INVALID_PRODUCT_STATUS_REQUEST'
      )
    }
    const res = await requestJson<StaffProductStatusResult>(
      `/api/admin/products/${encodeURIComponent(cleanId)}/status`,
      {
        method: 'POST',
        body: { status },
        signal: options?.signal,
        fetchImpl: options?.fetchImpl,
        strictJson: true,
      }
    )
    if (
      !res?.product ||
      res.product.id !== cleanId ||
      (res.product.status !== 'published' && res.product.status !== 'draft')
    ) {
      throw new AdminApiError(
        502,
        '商品状态更新响应异常 / Product status response mismatch',
        'INVALID_PRODUCT_RESPONSE'
      )
    }
    return res
  },
  updateProductVariant(
    productId: string,
    variantId: string,
    body: Record<string, unknown>
  ): Promise<{ product?: AdminProductSummary }> {
    return requestJson(
      `/api/admin/products/${encodeURIComponent(productId)}/variants/${encodeURIComponent(variantId)}`,
      { method: 'POST', body }
    )
  },
  listProductPricingSpecsBatch(
    productIds: string[],
    signal?: AbortSignal
  ): Promise<ProductPricingSpecBatchResponse> {
    const clean = productIds.filter(Boolean).slice(0, 100)
    if (clean.length === 0) return Promise.resolve({ specs: {} })
    return requestJson(
      `/api/admin/custom-orders/product-specs${qs({ product_ids: clean.join(',') })}`,
      { signal }
    )
  },
  getProductPricingSpec(productId: string, signal?: AbortSignal): Promise<ProductPricingSpecResponse> {
    return requestJson(`/api/admin/custom-orders/product-specs/${encodeURIComponent(productId)}`, {
      signal,
    })
  },
  updateProductPricingSpec(
    productId: string,
    body: StoreCustomProductPricing & { self_serve_deposit_enabled: boolean }
  ): Promise<{
    product_id: string
    spec: StoreCustomProductPricing & { product_id?: string; updated_at?: string | null }
    display?: ProductPricingSpecResponse['display']
  }> {
    return requestJson(`/api/admin/custom-orders/product-specs/${encodeURIComponent(productId)}`, {
      method: 'PUT',
      body: body as unknown as Record<string, unknown>,
    })
  },
  getProductAttributes(
    productId: string,
    signal?: AbortSignal
  ): Promise<{ product?: AdminProductSummary; attributes: ProductAttributesRecord }> {
    return requestJson(
      `/api/admin/store-management/product-attributes${qs({ id: productId })}`,
      { signal }
    )
  },
  updateProductAttributes(
    productId: string,
    attributes: ProductAttributesRecord | Record<string, unknown>
  ): Promise<{ product?: AdminProductSummary }> {
    return requestJson('/api/admin/store-management/product-attributes', {
      method: 'POST',
      body: { id: productId, attributes },
    })
  },
  prepareR2ImageUpload(
    body: DirectImageUploadPrepareRequest,
    signal?: AbortSignal
  ): Promise<DirectImageUploadPrepareResponse> {
    return requestJson<DirectImageUploadPrepareResponse>('/api/admin/r2-media-upload/prepare', {
      method: 'POST',
      body: body as unknown as Record<string, unknown>,
      signal,
      strictJson: true,
    })
  },
  completeR2ImageUpload(
    body: DirectImageUploadCompleteRequest,
    signal?: AbortSignal
  ): Promise<DirectImageUploadCompleteResponse> {
    return requestJson<DirectImageUploadCompleteResponse>('/api/admin/r2-media-upload/complete', {
      method: 'POST',
      body: body as unknown as Record<string, unknown>,
      signal,
      strictJson: true,
    })
  },
  async uploadAdminImage(file: File, signal?: AbortSignal): Promise<UploadedMedia> {
    return uploadAdminImageDirect(file, { signal })
  },
  async uploadAdminVideo(
    file: File,
    options: UploadAdminVideoDirectOptions
  ): Promise<UploadAdminVideoDirectResult> {
    return uploadAdminVideoDirect(file, options)
  },
  prepareR2VideoUpload(
    bytes: number,
    signal?: AbortSignal
  ): Promise<{ url: string; headers?: Record<string, string>; receipt: string }> {
    return requestJson('/api/admin/r2-video-upload', {
      method: 'POST',
      body: { action: 'prepare', bytes },
      signal,
      strictJson: true,
    })
  },
  completeR2VideoUpload(
    receipt: string,
    signal?: AbortSignal,
    size?: UploadDimensions
  ): Promise<UploadDimensions & { url: string; type: 'video' }> {
    return requestJson('/api/admin/r2-video-upload', {
      method: 'POST',
      body: { action: 'complete', receipt, ...displayDimensions(size?.width, size?.height) },
      signal,
      strictJson: true,
    })
  },

  // Categories & Tags
  listProductCategories(
    params: {
      q?: string
      limit?: number
      offset?: number
      include_descendants_tree?: boolean
      fields?: string
    } = {},
    signal?: AbortSignal
  ): Promise<{ product_categories: AdminProductCategory[]; count?: number; limit?: number; offset?: number }> {
    return requestJson(
      `/api/admin/product-categories${qs({
        q: params.q,
        limit: params.limit ?? 100,
        offset: params.offset,
        include_descendants_tree: params.include_descendants_tree,
        fields:
          params.fields ??
          'id,name,handle,description,is_active,is_internal,rank,parent_category_id,*parent_category,products.id',
      })}`,
      { signal }
    )
  },
  async createProductCategory(body: {
    name: string
    handle?: string
    description?: string
    parent_category_id?: string | null
    is_active?: boolean
    is_internal?: boolean
    rank?: number
  }): Promise<AdminProductCategory> {
    const res = await requestJson<{ product_category?: AdminProductCategory }>(
      '/api/admin/product-categories',
      { method: 'POST', body }
    )
    if (!res?.product_category) {
      throw new AdminApiError(502, 'Category create response mismatch', 'INVALID_CATEGORY_RESPONSE')
    }
    return res.product_category
  },
  async updateProductCategory(
    id: string,
    body: {
      name?: string
      handle?: string
      description?: string
      parent_category_id?: string | null
      is_active?: boolean
      is_internal?: boolean
      rank?: number
    }
  ): Promise<AdminProductCategory> {
    const res = await requestJson<{ product_category?: AdminProductCategory }>(
      `/api/admin/product-categories/${encodeURIComponent(id)}`,
      { method: 'POST', body }
    )
    if (!res?.product_category) {
      throw new AdminApiError(502, 'Category update response mismatch', 'INVALID_CATEGORY_RESPONSE')
    }
    return res.product_category
  },
  listProductTags(
    params: { q?: string; limit?: number; offset?: number } = {},
    signal?: AbortSignal
  ): Promise<{ product_tags: AdminProductTag[]; count?: number }> {
    return requestJson(
      `/api/admin/product-tags${qs({
        q: params.q,
        limit: params.limit ?? 100,
        offset: params.offset,
      })}`,
      { signal }
    )
  },

  // Store Reviews & Product Comments / Q&A
  listStoreReviews(
    section: ReviewSection,
    params: { status?: string; q?: string; product_id?: string; limit?: number; offset?: number } = {},
    signal?: AbortSignal
  ): Promise<ReviewListResponse> {
    return requestJson(
      `/api/admin/store-management/${section}${qs({
        status: params.status,
        q: params.q,
        product_id: params.product_id,
        limit: params.limit ?? 25,
        offset: params.offset,
      })}`,
      { signal }
    )
  },
  saveStoreReview(
    section: ReviewSection,
    body: { review: Record<string, unknown>; revision: number } | { action: 'import'; reviews: unknown[]; revision: number; kind?: string }
  ): Promise<{ success: boolean; revision: number }> {
    return requestJson(`/api/admin/store-management/${section}`, {
      method: 'POST',
      body,
    })
  },
  async getReviewSettings(
    section: ReviewSection,
    signal?: AbortSignal
  ): Promise<ReviewModerationSettings> {
    const res = await requestJson<{ settings: ReviewModerationSettings }>(
      `/api/admin/store-management/${section}?settings=true`,
      { signal }
    )
    return res.settings
  },
  async saveReviewSettings(
    section: ReviewSection,
    settings: ReviewModerationSettings
  ): Promise<ReviewModerationSettings> {
    const res = await requestJson<{ settings: ReviewModerationSettings }>(
      `/api/admin/store-management/${section}`,
      {
        method: 'POST',
        body: { action: 'settings', settings },
      }
    )
    return res.settings
  },

  // Legacy Read-Only Archive
  listLegacyOrders(
    params: { id?: string; limit?: number; offset?: number } = {},
    signal?: AbortSignal
  ): Promise<{ orders: LegacyWpOrderRaw[]; count: number; limit: number; offset: number }> {
    return requestJson(`/api/admin/legacy-orders${qs(params)}`, { signal })
  },
  listLegacyInvoices(
    params: { search?: string; limit?: number; offset?: number } = {},
    signal?: AbortSignal
  ): Promise<{ invoices: LegacyInvoiceRecord[]; count: number; limit: number; offset: number }> {
    return requestJson(`/api/admin/invoices${qs(params)}`, { signal })
  },

  // Finance Reconciliation, Refunds, Outbox
  listPaymentAnomalies(
    params: { q?: string; limit?: number; offset?: number } = {},
    signal?: AbortSignal
  ): Promise<{ anomalies: PaymentAnomalyRecord[]; limit: number; offset: number }> {
    return requestJson(`/api/admin/payment-reconciliation/anomalies${qs(params)}`, { signal })
  },
  listRefunds(
    params: {
      status?: RefundStatus
      custom_order_id?: string
      limit?: number
      offset?: number
    } = {},
    signal?: AbortSignal
  ): Promise<{ refunds: CustomRefundRecord[]; count: number; limit: number; offset: number }> {
    return requestJson(`/api/admin/custom-orders/refunds${qs(params)}`, { signal })
  },
  refundCustomOrder(
    orderId: string,
    body: {
      idempotency_key: string
      tranche_id: string
      amount_cents: number
      reason: string
      offline_reference?: string
      provider_refund_id?: string
      after_sales_reference?: string
    }
  ): Promise<CustomRefundReceipt> {
    return requestJson<CustomRefundReceipt>(
      `/api/admin/custom-orders/${encodeURIComponent(orderId)}/refunds`,
      { method: 'POST', body }
    )
  },
  closePendingRefund(id: string, body: { reason: string }): Promise<CustomRefundReceipt> {
    return requestJson<CustomRefundReceipt>(
      `/api/admin/custom-orders/refunds/${encodeURIComponent(id)}/close`,
      { method: 'POST', body }
    )
  },
  listOutboxEvents(
    params: {
      status?: OutboxStatus
      delivery_channel?: OutboxDeliveryChannel
      limit?: number
      offset?: number
    } = {},
    signal?: AbortSignal
  ): Promise<{ events: CustomOutboxEventRecord[]; count: number; limit: number; offset: number }> {
    return requestJson(`/api/admin/custom-orders/outbox${qs(params)}`, { signal })
  },
  replayOutboxEvent(id: string): Promise<{ id: string; status: string; next_retry_at: string }> {
    return requestJson(`/api/admin/custom-orders/outbox/${encodeURIComponent(id)}/replay`, {
      method: 'POST',
      body: {},
    })
  },
}

export interface PutBlobToR2Options {
  signal?: AbortSignal
  timeoutMs?: number
  fetchImpl?: typeof fetch
}

/**
 * Direct browser-to-R2 PUT via `fetch` with `redirect: 'error'`, `credentials: 'omit'`,
 * `referrerPolicy: 'no-referrer'`, and strictly a single `Content-Type` header.
 * Refuses HTTP 307/308 redirects so media binaries are never resent to a second origin.
 */
export async function putBlobToPresignedR2Url(
  verifiedUrl: string,
  blob: Blob,
  contentType: string,
  options: PutBlobToR2Options = {}
): Promise<void> {
  const fetchImpl = options.fetchImpl ?? fetch
  const outerSignal = options.signal
  if (outerSignal?.aborted) {
    throw new AdminApiError(0, '上传已取消 / Upload canceled.', 'UPLOAD_ABORTED')
  }

  const controller = new AbortController()
  let timedOut = false
  const onOuterAbort = () => controller.abort()
  outerSignal?.addEventListener('abort', onOuterAbort, { once: true })

  const timeoutMs = options.timeoutMs ?? 5 * 60 * 1000
  const timer =
    timeoutMs > 0
      ? setTimeout(() => {
          timedOut = true
          controller.abort()
        }, timeoutMs)
      : null

  let putRes: Response
  try {
    putRes = await fetchImpl(verifiedUrl, {
      method: 'PUT',
      body: blob,
      credentials: 'omit',
      redirect: 'error',
      referrerPolicy: 'no-referrer',
      headers: {
        'Content-Type': contentType,
      },
      signal: controller.signal,
    })
  } catch (err) {
    if (outerSignal?.aborted) {
      throw new AdminApiError(0, '上传已取消 / Upload canceled.', 'UPLOAD_ABORTED')
    }
    if (timedOut) {
      throw new AdminApiError(
        408,
        '上传超时，请重试 / Upload timed out, please try again.',
        'STORAGE_UPLOAD_TIMEOUT'
      )
    }
    if (err instanceof AdminApiError) throw err
    throw new AdminApiError(
      0,
      '上传网络异常，请重试 / Network error during upload, please try again.',
      'NETWORK_ERROR'
    )
  } finally {
    if (timer !== null) clearTimeout(timer)
    outerSignal?.removeEventListener('abort', onOuterAbort)
  }

  if (!putRes.ok) {
    throw new AdminApiError(
      putRes.status || 502,
      `上传失败，请重试 (${putRes.status}) / Upload failed, please try again.`,
      'STORAGE_UPLOAD_FAILED'
    )
  }
}

export type AdminMediaUploadStage = 'preprocess' | 'prepare' | 'upload' | 'complete'

/**
 * Maps any admin image/video upload failure strictly by stage, code, HTTP status,
 * and Retry-After into clean business copy — never exposing backend vendor/storage jargon
 * (such as "R2", "Cloudflare", "presigned", or raw signed URLs/tickets).
 */
export function mapAdminMediaUploadError(
  err: unknown,
  options: {
    mediaKind: 'image' | 'video'
    stage: AdminMediaUploadStage
    locale?: 'zh-CN' | 'en'
  }
): string {
  const isEn = options.locale === 'en'
  const isVideo = options.mediaKind === 'video'
  const mediaZh = isVideo ? '视频' : '图片'
  const mediaEn = isVideo ? 'Video' : 'Image'
  const mediaEnLower = mediaEn.toLowerCase()

  const apiErr = err instanceof AdminApiError ? err : null
  const code = apiErr?.code
  const status = apiErr?.status
  const retryAfter = apiErr?.retryAfter

  if (code === 'UPLOAD_ABORTED') {
    return isEn ? 'Upload canceled.' : '上传已取消。'
  }
  if (code === 'EMPTY_FILE') {
    return isEn ? `Selected ${mediaEnLower} file is empty.` : `所选${mediaZh}文件为空。`
  }
  if (code === 'FILE_TOO_LARGE') {
    return isVideo
      ? isEn
        ? 'Video is too large and still exceeds the 50 MB limit after optimization. Please trim it and try again.'
        : '视频体积过大，优化后仍超过 50 MB 上限，请适当缩短时长后重试。'
      : isEn
        ? 'Image file must be 10 MB or smaller.'
        : '图片文件大小不能超过 10 MB。'
  }
  if (code === 'UNSUPPORTED_VIDEO_TYPE') {
    return isEn
      ? 'Unsupported video format. Please choose an MP4, MOV, or WebM video file.'
      : '不支持的视频格式，请选择 MP4、MOV 或 WebM 视频文件。'
  }
  if (code === 'BROWSER_UNSUPPORTED') {
    return isEn
      ? 'This browser cannot optimize videos automatically. Please use the latest Chrome, Edge, or Safari and try again.'
      : '当前浏览器暂不支持自动优化视频，请使用最新版 Chrome、Edge 或 Safari 浏览器后重试。'
  }
  if (code === 'VIDEO_PROCESS_FAILED') {
    return isEn
      ? 'Could not process this video. Please verify the file is playable or try another video.'
      : '无法处理该视频，请检查视频文件是否完整或更换文件后重试。'
  }
  if (code === 'UNSUPPORTED_IMAGE_TYPE') {
    return isEn
      ? 'Unsupported format. Please choose WebP, JPG, PNG, or GIF (max 10 MB).'
      : '不支持的图片格式，请选择 WebP、JPG、PNG 或 GIF（最大 10 MB）。'
  }
  if (code === 'IMAGE_PROCESS_FAILED') {
    return isEn
      ? 'Could not process this image. Please choose another photo (max 10 MB).'
      : '无法处理该图片，请更换其他图片后重试（最大 10 MB）。'
  }
  if (status === 401 || code === 'UNAUTHORIZED') {
    return isEn
      ? 'Session expired. Please sign in again.'
      : '登录会话已过期，请重新登录。'
  }
  if (status === 403 && code === 'INVALID_UPLOAD_TICKET') {
    return isEn
      ? 'Upload expired. Please upload again.'
      : '上传已过期，请重新上传。'
  }
  if (status === 403 || code === 'FORBIDDEN') {
    return isEn
      ? `You do not have permission to upload ${mediaEnLower}s.`
      : `当前账号无权上传${mediaZh}。`
  }
  if (status === 400 || status === 422 || code === 'INVALID_MEDIA_FILE') {
    return isVideo
      ? isEn
        ? 'Please choose a valid MP4 video (max 50 MB).'
        : '请选择有效的 MP4 视频文件（最大 50 MB）。'
      : isEn
        ? 'Please choose a valid WebP, JPG, PNG, or GIF image (max 10 MB).'
        : '请选择有效的 WebP、JPG、PNG 或 GIF 图片（最大 10 MB）。'
  }
  if (status === 409 || code === 'UPLOAD_CONFLICT') {
    return isEn
      ? `${mediaEn} upload was incomplete or changed. Please upload again.`
      : `${mediaZh}上传未完成或已变更，请重新上传。`
  }
  if (status === 410 || code === 'DIRECT_UPLOAD_REQUIRED') {
    return isEn
      ? 'Upload service updated. Please refresh the page and try again.'
      : '上传服务已更新，请刷新页面后重试。'
  }
  if (status === 429 || code === 'RATE_LIMITED') {
    const secs = retryAfter ? Number.parseInt(retryAfter, 10) : NaN
    if (Number.isFinite(secs) && secs > 0) {
      return isEn
        ? `Too many uploads. Please wait ${secs}s and try again.`
        : `上传过于频繁，请 ${secs} 秒后重试。`
    }
    return isEn
      ? 'Too many uploads right now. Please wait a moment and try again.'
      : '上传过于频繁，请稍后重试。'
  }
  if (status === 408 || code === 'STORAGE_UPLOAD_TIMEOUT') {
    return isEn
      ? `${mediaEn} upload timed out. Please try again.`
      : `${mediaZh}上传超时，请重试。`
  }
  if (code === 'NETWORK_ERROR' || code === 'UPSTREAM_STREAM_INTERRUPTED') {
    return isEn
      ? `Network interrupted during ${mediaEnLower} upload. Please try again.`
      : `${mediaZh}上传过程中网络连接中断，请重试。`
  }
  if (status === 503 || code === 'UPSTREAM_UNAVAILABLE') {
    return isEn
      ? `${mediaEn} upload service is temporarily unavailable. Please try again shortly.`
      : `${mediaZh}上传服务暂时不可用，请稍后重试。`
  }
  if (options.stage === 'prepare') {
    return isEn
      ? `Unable to start ${mediaEnLower} upload. Please try again.`
      : `${mediaZh}上传初始化失败，请重试。`
  }
  if (options.stage === 'complete') {
    return isEn
      ? `${mediaEn} upload could not be confirmed. Please try again.`
      : `${mediaZh}上传确认失败，请重试。`
  }
  return isEn
    ? `${mediaEn} upload failed. Please try again.`
    : `${mediaZh}上传失败，请重试。`
}

function wrapAdminUploadStageError(
  err: unknown,
  mediaKind: 'image' | 'video',
  stage: AdminMediaUploadStage
): AdminApiError {
  if (err instanceof AdminApiError) {
    return new AdminApiError(
      err.status,
      mapAdminMediaUploadError(err, { mediaKind, stage }),
      err.code,
      err.conflicts,
      undefined,
      err.retryAfter
    )
  }
  return new AdminApiError(
    502,
    mapAdminMediaUploadError(err, { mediaKind, stage }),
    'UPLOAD_FAILED'
  )
}

export interface UploadAdminImageDirectOptions {
  signal?: AbortSignal
  fetchImpl?: typeof fetch
  preprocessOptions?: PreprocessImageOptions
  r2UrlOverrides?: { origin?: string; prefix?: string; bucket?: string; requirePin?: boolean }
}

export interface UploadedMedia {
  url: string
  width: number | null
  height: number | null
}

function uploadedMedia(url: string, server: UploadDimensions, local: UploadDimensions): UploadedMedia {
  const size = displayDimensions(server.width, server.height) ?? displayDimensions(local.width, local.height)
  return { url, width: size?.width ?? null, height: size?.height ?? null }
}

/**
 * 3-layer browser image preprocessing (2048px) -> JSON prepare -> verified R2 direct PUT
 * (single Content-Type header, omit credentials, error on redirect, no-referrer) -> JSON complete.
 * Never falls back to server binary relay under any failure condition.
 */
export async function uploadAdminImageDirect(
  file: File,
  options: UploadAdminImageDirectOptions = {}
): Promise<UploadedMedia> {
  const fetchImpl = options.fetchImpl ?? fetch
  const signal = options.signal

  let processed
  try {
    processed = await preprocessImageForDirectUpload(file, {
      ...options.preprocessOptions,
      maxEdgePx: options.preprocessOptions?.maxEdgePx ?? ADMIN_IMAGE_MAX_EDGE_PX,
    })
  } catch (err) {
    if (err instanceof ImagePreprocessError) {
      throw wrapAdminUploadStageError(
        new AdminApiError(400, err.message, err.code),
        'image',
        'preprocess'
      )
    }
    throw wrapAdminUploadStageError(err, 'image', 'preprocess')
  }

  if (signal?.aborted) {
    throw new AdminApiError(0, '上传已取消 / Upload canceled.', 'UPLOAD_ABORTED')
  }

  const prepareBody: DirectImageUploadPrepareRequest = {
    filename: processed.filename,
    content_type: processed.contentType,
    content_length: processed.sizeBytes,
  }

  let prepared: DirectImageUploadPrepareResponse
  try {
    prepared = await requestJson<DirectImageUploadPrepareResponse>(
      '/api/admin/r2-media-upload/prepare',
      {
        method: 'POST',
        body: prepareBody as unknown as Record<string, unknown>,
        signal,
        fetchImpl,
        strictJson: true,
      }
    )
  } catch (err) {
    throw wrapAdminUploadStageError(err, 'image', 'prepare')
  }

  if (signal?.aborted) {
    throw new AdminApiError(0, '上传已取消 / Upload canceled.', 'UPLOAD_ABORTED')
  }

  const verifiedUrl = validateClientAdminR2UploadUrl(
    prepared.upload_url,
    'image',
    options.r2UrlOverrides
  )
  const verifiedContentType = extractSingleR2ContentType(
    prepared.headers,
    processed.contentType
  )
  const uploadTicket =
    typeof prepared.upload_ticket === 'string' ? prepared.upload_ticket.trim() : ''

  if (
    prepared.method !== 'PUT' ||
    !verifiedUrl ||
    !verifiedContentType ||
    !isImageUploadMimeType(verifiedContentType) ||
    !uploadTicket
  ) {
    throw new AdminApiError(
      502,
      '图片上传初始化失败，请重试 / Unable to start image upload, please try again.',
      'INVALID_UPLOAD_RESPONSE'
    )
  }

  try {
    await putBlobToPresignedR2Url(verifiedUrl, processed.blob, verifiedContentType, {
      signal,
      timeoutMs: 2 * 60 * 1000,
      fetchImpl,
    })
  } catch (err) {
    throw wrapAdminUploadStageError(err, 'image', 'upload')
  }

  if (signal?.aborted) {
    throw new AdminApiError(0, '上传已取消 / Upload canceled.', 'UPLOAD_ABORTED')
  }

  const completeBody: DirectImageUploadCompleteRequest = {
    upload_ticket: uploadTicket,
    ...displayDimensions(processed.width, processed.height),
  }
  let completed: DirectImageUploadCompleteResponse
  try {
    completed = await requestJson<DirectImageUploadCompleteResponse>(
      '/api/admin/r2-media-upload/complete',
      {
        method: 'POST',
        body: completeBody as unknown as Record<string, unknown>,
        signal,
        fetchImpl,
        strictJson: true,
      }
    )
  } catch (err) {
    throw wrapAdminUploadStageError(err, 'image', 'complete')
  }

  const production = process.env.NODE_ENV === 'production'
  const stagingPrefix =
    (production ? undefined : options.r2UrlOverrides?.prefix) ??
    process.env.NEXT_PUBLIC_R2_UPLOAD_PATH_PREFIX
  const verifiedCdnUrl = validatePublishedAdminCdnUrl(completed?.url, 'image', {
    stagingPrefix,
    expectedKey: typeof completed?.key === 'string' ? completed.key : '',
    expectedContentType:
      typeof completed?.content_type === 'string' ? completed.content_type : processed.contentType,
  })
  if (!verifiedCdnUrl) {
    throw new AdminApiError(
      502,
      '图片上传结果校验失败，请重试 / Could not verify uploaded image, please try again.',
      'INVALID_UPLOAD_RESPONSE'
    )
  }

  return uploadedMedia(verifiedCdnUrl, completed, processed)
}

export type AdminVideoUploadProgressEvent =
  | {
      stage: 'optimizing_primary' | 'generating_cover' | 'extracting_poster'
      percent: number
    }
  | {
      stage: 'uploading_primary' | 'uploading_cover' | 'uploading_poster' | 'finalizing'
    }

export function formatAdminVideoUploadProgress(
  event: AdminVideoUploadProgressEvent,
  locale: 'zh-CN' | 'en' = 'zh-CN'
): string {
  const isEn = locale === 'en'
  if (event.stage === 'optimizing_primary') {
    const pct = Math.max(0, Math.min(100, Math.round(event.percent)))
    return isEn ? `Optimizing video ${pct}%…` : `正在优化视频 ${pct}%…`
  }
  if (event.stage === 'generating_cover') {
    const pct = Math.max(0, Math.min(100, Math.round(event.percent)))
    return isEn ? `Generating cover clip ${pct}%…` : `正在生成动态封面 ${pct}%…`
  }
  if (event.stage === 'extracting_poster') {
    return isEn ? 'Generating cover image…' : '正在生成封面图…'
  }
  if (event.stage === 'uploading_primary') {
    return isEn ? 'Uploading…' : '正在上传…'
  }
  if (event.stage === 'uploading_cover') {
    return isEn ? 'Uploading cover clip…' : '正在上传动态封面…'
  }
  if (event.stage === 'uploading_poster') {
    return isEn ? 'Uploading cover image…' : '正在上传封面图…'
  }
  return isEn ? 'Finalizing…' : '正在完成处理…'
}

export interface UploadAdminVideoDirectOptions {
  slot: 'catalog_cover_video' | 'video'
  deriveCoverVideo?: boolean
  derivePosterImage?: boolean
  signal?: AbortSignal
  fetchImpl?: typeof fetch
  preprocessRuntime?: BrowserVideoPreprocessRuntime
  r2UrlOverrides?: { origin?: string; prefix?: string; bucket?: string; requirePin?: boolean }
  onProgress?: (event: AdminVideoUploadProgressEvent) => void
}

export interface UploadAdminVideoDirectResult extends UploadedMedia {
  coverVideo?: UploadedMedia
  posterImage?: UploadedMedia
  coverVideoUrl?: string
  posterImageUrl?: string
  primaryBytes: number
  originalBytes: number
  coverBytes?: number
  posterBytes?: number
}

async function uploadPreparedVideoBlobToR2(
  processed: UploadDimensions & { blob: Blob },
  options: {
    signal?: AbortSignal
    fetchImpl: typeof fetch
    r2UrlOverrides?: UploadAdminVideoDirectOptions['r2UrlOverrides']
    onStage?: (stage: 'uploading' | 'finalizing') => void
  }
): Promise<UploadedMedia> {
  const { blob } = processed
  const { signal, fetchImpl } = options

  if (signal?.aborted) {
    throw new AdminApiError(0, '上传已取消 / Upload canceled.', 'UPLOAD_ABORTED')
  }

  let prepared: { url: string; headers?: Record<string, string>; receipt: string }
  try {
    prepared = await requestJson('/api/admin/r2-video-upload', {
      method: 'POST',
      body: { action: 'prepare', bytes: blob.size },
      signal,
      fetchImpl,
      strictJson: true,
    })
  } catch (err) {
    throw wrapAdminUploadStageError(err, 'video', 'prepare')
  }

  if (signal?.aborted) {
    throw new AdminApiError(0, '上传已取消 / Upload canceled.', 'UPLOAD_ABORTED')
  }

  const verifiedUrl = validateClientAdminR2UploadUrl(
    prepared.url,
    'video',
    options.r2UrlOverrides
  )
  const verifiedContentType = extractSingleR2ContentType(prepared.headers, 'video/mp4')
  const receipt = typeof prepared.receipt === 'string' ? prepared.receipt.trim() : ''
  if (!verifiedUrl || !verifiedContentType || !receipt) {
    throw new AdminApiError(
      502,
      '视频上传初始化失败，请重试 / Unable to start video upload, please try again.',
      'INVALID_UPLOAD_RESPONSE'
    )
  }

  options.onStage?.('uploading')
  try {
    await putBlobToPresignedR2Url(verifiedUrl, blob, verifiedContentType, {
      signal,
      timeoutMs: 5 * 60 * 1000,
      fetchImpl,
    })
  } catch (err) {
    throw wrapAdminUploadStageError(err, 'video', 'upload')
  }

  if (signal?.aborted) {
    throw new AdminApiError(0, '上传已取消 / Upload canceled.', 'UPLOAD_ABORTED')
  }

  options.onStage?.('finalizing')
  let completed: UploadDimensions & { url: string; type: 'video' }
  try {
    completed = await requestJson('/api/admin/r2-video-upload', {
      method: 'POST',
      body: { action: 'complete', receipt, ...displayDimensions(processed.width, processed.height) },
      signal,
      fetchImpl,
      strictJson: true,
    })
  } catch (err) {
    throw wrapAdminUploadStageError(err, 'video', 'complete')
  }

  const production = process.env.NODE_ENV === 'production'
  const stagingPrefix =
    (production ? undefined : options.r2UrlOverrides?.prefix) ??
    process.env.NEXT_PUBLIC_R2_UPLOAD_PATH_PREFIX
  const verifiedVideoUrl = validatePublishedAdminCdnUrl(completed?.url, 'video', {
    stagingPrefix,
    expectedContentType: 'video/mp4',
  })
  if (!verifiedVideoUrl) {
    throw new AdminApiError(
      502,
      '视频上传结果校验失败，请重试 / Could not verify uploaded video, please try again.',
      'INVALID_UPLOAD_RESPONSE'
    )
  }

  return uploadedMedia(verifiedVideoUrl, completed, processed)
}

async function uploadPreprocessedImageToR2(
  processed: PreprocessedImageResult,
  options: {
    signal?: AbortSignal
    fetchImpl: typeof fetch
    r2UrlOverrides?: UploadAdminVideoDirectOptions['r2UrlOverrides']
  }
): Promise<UploadedMedia> {
  const { signal, fetchImpl } = options

  if (signal?.aborted) {
    throw new AdminApiError(0, '上传已取消 / Upload canceled.', 'UPLOAD_ABORTED')
  }

  const prepareBody: DirectImageUploadPrepareRequest = {
    filename: processed.filename,
    content_type: processed.contentType,
    content_length: processed.sizeBytes,
  }

  let prepared: DirectImageUploadPrepareResponse
  try {
    prepared = await requestJson<DirectImageUploadPrepareResponse>(
      '/api/admin/r2-media-upload/prepare',
      {
        method: 'POST',
        body: prepareBody as unknown as Record<string, unknown>,
        signal,
        fetchImpl,
        strictJson: true,
      }
    )
  } catch (err) {
    throw wrapAdminUploadStageError(err, 'image', 'prepare')
  }

  if (signal?.aborted) {
    throw new AdminApiError(0, '上传已取消 / Upload canceled.', 'UPLOAD_ABORTED')
  }

  const verifiedUrl = validateClientAdminR2UploadUrl(
    prepared.upload_url,
    'image',
    options.r2UrlOverrides
  )
  const verifiedContentType = extractSingleR2ContentType(
    prepared.headers,
    processed.contentType
  )
  const uploadTicket =
    typeof prepared.upload_ticket === 'string' ? prepared.upload_ticket.trim() : ''

  if (
    prepared.method !== 'PUT' ||
    !verifiedUrl ||
    !verifiedContentType ||
    !isImageUploadMimeType(verifiedContentType) ||
    !uploadTicket
  ) {
    throw new AdminApiError(
      502,
      '图片上传初始化失败，请重试 / Unable to start image upload, please try again.',
      'INVALID_UPLOAD_RESPONSE'
    )
  }

  try {
    await putBlobToPresignedR2Url(verifiedUrl, processed.blob, verifiedContentType, {
      signal,
      timeoutMs: 2 * 60 * 1000,
      fetchImpl,
    })
  } catch (err) {
    throw wrapAdminUploadStageError(err, 'image', 'upload')
  }

  if (signal?.aborted) {
    throw new AdminApiError(0, '上传已取消 / Upload canceled.', 'UPLOAD_ABORTED')
  }

  let completed: DirectImageUploadCompleteResponse
  try {
    completed = await requestJson<DirectImageUploadCompleteResponse>(
      '/api/admin/r2-media-upload/complete',
      {
        method: 'POST',
        body: { upload_ticket: uploadTicket, ...displayDimensions(processed.width, processed.height) },
        signal,
        fetchImpl,
        strictJson: true,
      }
    )
  } catch (err) {
    throw wrapAdminUploadStageError(err, 'image', 'complete')
  }

  const production = process.env.NODE_ENV === 'production'
  const stagingPrefix =
    (production ? undefined : options.r2UrlOverrides?.prefix) ??
    process.env.NEXT_PUBLIC_R2_UPLOAD_PATH_PREFIX
  const verifiedCdnUrl = validatePublishedAdminCdnUrl(completed?.url, 'image', {
    stagingPrefix,
    expectedKey: typeof completed?.key === 'string' ? completed.key : '',
    expectedContentType:
      typeof completed?.content_type === 'string' ? completed.content_type : processed.contentType,
  })
  if (!verifiedCdnUrl) {
    throw new AdminApiError(
      502,
      '图片上传结果校验失败，请重试 / Could not verify uploaded image, please try again.',
      'INVALID_UPLOAD_RESPONSE'
    )
  }

  return uploadedMedia(verifiedCdnUrl, completed, processed)
}

/**
 * Pure browser-side video compression + direct storage PUT upload pipeline.
 * - Compresses detail video (<=1080p H.264 + AAC MP4) or cover clip (6s muted 540p ~300-600 KB)
 * - Auto-derives lightweight dynamic cover video and first-frame WebP poster when requested
 * - Never sends video/image binary payloads through the application server
 */
export async function uploadAdminVideoDirect(
  file: File,
  options: UploadAdminVideoDirectOptions
): Promise<UploadAdminVideoDirectResult> {
  const fetchImpl = options.fetchImpl ?? fetch
  const signal = options.signal

  let bundle
  try {
    bundle = await prepareProductVideoBundle(file, {
      slot: options.slot,
      deriveCoverVideo: options.deriveCoverVideo,
      derivePosterImage: options.derivePosterImage,
      signal,
      runtime: options.preprocessRuntime,
      onProgress: update => {
        options.onProgress?.({
          stage: update.phase,
          percent: update.percent,
        })
      },
    })
  } catch (err) {
    if (err instanceof VideoPreprocessError) {
      throw wrapAdminUploadStageError(
        new AdminApiError(err.code === 'UPLOAD_ABORTED' ? 0 : 400, err.message, err.code),
        'video',
        'preprocess'
      )
    }
    throw wrapAdminUploadStageError(err, 'video', 'preprocess')
  }

  if (signal?.aborted) {
    throw new AdminApiError(0, '上传已取消 / Upload canceled.', 'UPLOAD_ABORTED')
  }

  const primary = await uploadPreparedVideoBlobToR2(bundle.primary, {
    signal,
    fetchImpl,
    r2UrlOverrides: options.r2UrlOverrides,
    onStage: stage => {
      options.onProgress?.({
        stage: stage === 'uploading' ? 'uploading_primary' : 'finalizing',
      })
    },
  })

  let coverVideo: UploadedMedia | undefined
  if (bundle.derivedCoverVideo) {
    if (signal?.aborted) {
      throw new AdminApiError(0, '上传已取消 / Upload canceled.', 'UPLOAD_ABORTED')
    }
    try {
      coverVideo = await uploadPreparedVideoBlobToR2(bundle.derivedCoverVideo, {
        signal,
        fetchImpl,
        r2UrlOverrides: options.r2UrlOverrides,
        onStage: stage => {
          options.onProgress?.({
            stage: stage === 'uploading' ? 'uploading_cover' : 'finalizing',
          })
        },
      })
    } catch (err) {
      if (signal?.aborted || (err instanceof AdminApiError && err.code === 'UPLOAD_ABORTED')) {
        throw new AdminApiError(0, '上传已取消 / Upload canceled.', 'UPLOAD_ABORTED')
      }
      // Best-effort derived cover upload: keep already-uploaded primary detail video
    }
  }

  let posterImage: UploadedMedia | undefined
  if (bundle.derivedPosterImage) {
    if (signal?.aborted) {
      throw new AdminApiError(0, '上传已取消 / Upload canceled.', 'UPLOAD_ABORTED')
    }
    try {
      options.onProgress?.({ stage: 'uploading_poster' })
      posterImage = await uploadPreprocessedImageToR2(bundle.derivedPosterImage, {
        signal,
        fetchImpl,
        r2UrlOverrides: options.r2UrlOverrides,
      })
    } catch (err) {
      if (signal?.aborted || (err instanceof AdminApiError && err.code === 'UPLOAD_ABORTED')) {
        throw new AdminApiError(0, '上传已取消 / Upload canceled.', 'UPLOAD_ABORTED')
      }
      // Best-effort derived poster upload: keep already-uploaded primary video
    }
  }

  return {
    ...primary,
    ...(coverVideo ? { coverVideo, coverVideoUrl: coverVideo.url } : {}),
    ...(posterImage ? { posterImage, posterImageUrl: posterImage.url } : {}),
    primaryBytes: bundle.primary.sizeBytes,
    originalBytes: bundle.primary.originalSizeBytes,
    ...(coverVideo && bundle.derivedCoverVideo
      ? { coverBytes: bundle.derivedCoverVideo.sizeBytes }
      : {}),
    ...(posterImage && bundle.derivedPosterImage
      ? { posterBytes: bundle.derivedPosterImage.sizeBytes }
      : {}),
  }
}
