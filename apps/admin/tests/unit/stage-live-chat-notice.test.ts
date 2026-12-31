import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

import { crmReference } from '../../../../packages/contracts/src/live-chat-crm.ts'
import type {
  AdminOrderProgressNoticesResponse,
  ProgressNoticeRecipientResolution,
} from '../../../../packages/contracts/src/order-progress-notices.ts'
import {
  validateAdminProxyMethod,
  validateAdminProxySegments,
} from '../../src/lib/bff/proxy-guard.ts'
import {
  buildNoticeMessageWithLink,
  countVisibleMediaInVersion,
  createNoticeRequestId,
  findPriorNoticeForStageVersion,
  formatNoticeStageLabel,
  formatNoticeStageVersion,
  isAdminOrderStageLiveChatNoticeEnabled,
  isChatDeliveryInProgress,
  isEmailDeliveryInProgress,
  isRecipientEmailEdited,
  isStageBatchResponse,
  isValidRecipientEmail,
  listAvailableNoticeStages,
  listVersionsForNoticeStage,
  MAX_BATCH_STAGE_NOTICES,
  MAX_LIVE_CHAT_NOTICE_MEDIA,
  resolveBatchNoticeSubmitLabel,
  resolveBatchSelectionState,
  resolveInitialNoticeChannels,
  resolveInitialNoticeSelection,
  resolveInitialRecipientCustomerId,
  resolveManualStageNoticeState,
  resolveQueueRowLiveChatBadge,
  resolveSingleNoticeSubmitLabel,
  selectDefaultSendableMediaIds,
  toggleSelectedNoticeMediaId,
  translateEmailDeliveryStatus,
  translateNoticeDeliveryStatus,
  translateUnsendableMediaReason,
  type NoticeHistoryItem,
  type NoticeStageVersion,
} from '../../src/lib/stage-live-chat-notice-helpers.ts'

const THIS_DIR = path.dirname(fileURLToPath(import.meta.url))
const ADMIN_SRC = path.resolve(THIS_DIR, '../../src')

const VALID_ORDER_ID = 'ORD_0123456789ABCDEF0123456789ABCDEF'
const VALID_DELIVERY_ID = '11111111-2222-4333-8444-555555555555'

test('proxy-guard allowlists the 4 unified-order progress-notices routes and enforces exact HTTP methods', () => {
  const routes: Array<{
    segments: string[]
    expectedPath: string
    allowedMethods: string[]
    rejectedMethods: string[]
    allowHeader: string
  }> = [
    {
      segments: ['unified-orders', VALID_ORDER_ID, 'progress-notices'],
      expectedPath: `/admin/unified-orders/${VALID_ORDER_ID}/progress-notices`,
      allowedMethods: ['GET', 'POST'],
      rejectedMethods: ['PUT', 'PATCH', 'DELETE'],
      allowHeader: 'GET, POST',
    },
    {
      segments: ['unified-orders', VALID_ORDER_ID, 'progress-notices', VALID_DELIVERY_ID, 'retry'],
      expectedPath: `/admin/unified-orders/${VALID_ORDER_ID}/progress-notices/${VALID_DELIVERY_ID}/retry`,
      allowedMethods: ['POST'],
      rejectedMethods: ['GET', 'PUT', 'PATCH', 'DELETE'],
      allowHeader: 'POST',
    },
    {
      segments: [
        'unified-orders',
        VALID_ORDER_ID,
        'progress-notices',
        VALID_DELIVERY_ID,
        'notice-link',
      ],
      expectedPath: `/admin/unified-orders/${VALID_ORDER_ID}/progress-notices/${VALID_DELIVERY_ID}/notice-link`,
      allowedMethods: ['POST'],
      rejectedMethods: ['GET', 'PUT', 'PATCH', 'DELETE'],
      allowHeader: 'POST',
    },
  ]

  for (const route of routes) {
    const segRes = validateAdminProxySegments(route.segments)
    assert.equal(segRes.ok, true, `Expected ${route.segments.join('/')} to pass`)
    if (!segRes.ok) continue
    assert.equal(segRes.prefix, 'unified-orders')
    assert.equal(segRes.adminPath, route.expectedPath)

    for (const method of route.allowedMethods) {
      const okMethod = validateAdminProxyMethod('unified-orders', segRes.adminPath, method)
      assert.equal(okMethod.ok, true, `Expected ${method} ${segRes.adminPath} to be allowed`)
    }
    for (const badMethod of route.rejectedMethods) {
      const res = validateAdminProxyMethod('unified-orders', segRes.adminPath, badMethod)
      assert.equal(res.ok, false, `Expected ${badMethod} ${segRes.adminPath} to be blocked`)
      if (!res.ok) {
        assert.equal(res.status, 405)
        assert.equal(res.allow, route.allowHeader)
      }
    }
  }

  const blockedSegments: string[][] = [
    ['unified-orders', 'progress-notices'],
    ['unified-orders', 'progress-notices', VALID_DELIVERY_ID, 'retry'],
    ['unified-orders', 'pricing', 'progress-notices'],
    ['unified-orders', 'stage-media', 'progress-notices'],
    ['unified-orders', VALID_ORDER_ID, 'progress-notices', VALID_DELIVERY_ID],
    ['unified-orders', VALID_ORDER_ID, 'progress-notices', 'not-a-uuid', 'retry'],
    ['unified-orders', VALID_ORDER_ID, 'progress-notices', 'not-a-uuid', 'notice-link'],
    ['unified-orders', VALID_ORDER_ID, 'progress-notices', VALID_DELIVERY_ID, 'cancel'],
    ['unified-orders', VALID_ORDER_ID, 'progress-notices', VALID_DELIVERY_ID, 'retry', 'extra'],
    [
      'unified-orders',
      VALID_ORDER_ID,
      'progress-notices',
      VALID_DELIVERY_ID,
      'notice-link',
      'extra',
    ],
    ['unified-orders', VALID_ORDER_ID, 'progress-notices', '..', 'retry'],
    ['unified-orders', VALID_ORDER_ID, 'progress-notices', '%2e%2e', 'notice-link'],
    ['unified-orders', '-bad-id', 'progress-notices'],
  ]

  for (const segments of blockedSegments) {
    const res = validateAdminProxySegments(segments)
    assert.equal(res.ok, false, `Expected ${JSON.stringify(segments)} to be rejected`)
  }
})

test('recipient account resolution handles single_account, multiple_accounts, and no_account accurately', () => {
  const single: ProgressNoticeRecipientResolution = {
    mode: 'single_account',
    accounts: [
      { medusa_customer_id: 'cus_single_01', email: 'sophia@atelier.com', is_primary: true },
    ],
    recommended_medusa_customer_id: 'cus_single_01',
    fallback_track_eligible: true,
  }
  assert.equal(resolveInitialRecipientCustomerId(single), 'cus_single_01')

  const multiple: ProgressNoticeRecipientResolution = {
    mode: 'multiple_accounts',
    accounts: [
      { medusa_customer_id: 'cus_old_01', email: 'old@atelier.com', is_primary: false },
      { medusa_customer_id: 'cus_rec_02', email: 'vip@atelier.com', is_primary: true },
    ],
    recommended_medusa_customer_id: 'cus_rec_02',
    fallback_track_eligible: true,
  }
  assert.equal(resolveInitialRecipientCustomerId(multiple), 'cus_rec_02')

  const multipleFallbackPrimary: ProgressNoticeRecipientResolution = {
    mode: 'multiple_accounts',
    accounts: [
      { medusa_customer_id: 'cus_a', email: 'a@atelier.com', is_primary: false },
      { medusa_customer_id: 'cus_b', email: 'b@atelier.com', is_primary: true },
    ],
    recommended_medusa_customer_id: null,
    fallback_track_eligible: true,
  }
  assert.equal(resolveInitialRecipientCustomerId(multipleFallbackPrimary), 'cus_b')

  const noAccount: ProgressNoticeRecipientResolution = {
    mode: 'no_account',
    accounts: [],
    recommended_medusa_customer_id: null,
    fallback_track_eligible: true,
  }
  assert.equal(resolveInitialRecipientCustomerId(noAccount), null)
})

test('stage/version selection, media selection defaults, unsendable gating, and 20-item cap work as specified', () => {
  const stageVersions: NoticeStageVersion[] = [
    {
      stage_bucket: 'sketch',
      version_no: 1,
      media: [
        {
          id: 'm_sketch_1',
          stage_bucket: 'sketch',
          version_no: 1,
          media_type: 'image',
          url: 'https://img.3654u.top/sketch-1.webp',
          file_name: 'sketch-1.webp',
          sendable_to_live_chat: true,
          unsendable_reason: null,
        },
      ],
    },
    {
      stage_bucket: 'cad',
      version_no: 2,
      media: [
        {
          id: 'm_cad_v2_1',
          stage_bucket: 'cad',
          version_no: 2,
          media_type: 'image',
          url: 'https://img.3654u.top/cad-v2-1.webp',
          file_name: 'cad-v2-1.webp',
          sendable_to_live_chat: true,
          unsendable_reason: null,
        },
        {
          id: 'm_cad_v2_video',
          stage_bucket: 'cad',
          version_no: 2,
          media_type: 'video',
          url: 'https://img.3654u.top/cad-v2-spin.mp4',
          file_name: 'cad-v2-spin.mp4',
          sendable_to_live_chat: true,
          unsendable_reason: null,
        },
        {
          id: 'm_cad_v2_bad',
          stage_bucket: 'cad',
          version_no: 2,
          media_type: 'image',
          url: 'https://legacy.example.com/raw.tiff',
          file_name: 'raw.tiff',
          sendable_to_live_chat: false,
          unsendable_reason: 'UNSUPPORTED_MEDIA_URL',
        },
      ],
    },
    {
      stage_bucket: 'cad',
      version_no: 1,
      media: [
        {
          id: 'm_cad_v1_1',
          stage_bucket: 'cad',
          version_no: 1,
          media_type: 'image',
          url: 'https://img.3654u.top/cad-v1-1.webp',
          file_name: 'cad-v1-1.webp',
          sendable_to_live_chat: true,
          unsendable_reason: null,
        },
      ],
    },
  ]

  // Exact initial match
  assert.deepEqual(resolveInitialNoticeSelection(stageVersions, 'cad', 1), {
    stageBucket: 'cad',
    versionNo: 1,
  })
  // Stage-only selects highest version of that stage
  assert.deepEqual(resolveInitialNoticeSelection(stageVersions, 'cad', null), {
    stageBucket: 'cad',
    versionNo: 2,
  })
  // Default selects latest crafting stage (cad > sketch) and its highest version
  assert.deepEqual(resolveInitialNoticeSelection(stageVersions), {
    stageBucket: 'cad',
    versionNo: 2,
  })
  assert.deepEqual(listAvailableNoticeStages(stageVersions), ['sketch', 'cad'])
  assert.deepEqual(
    listVersionsForNoticeStage(stageVersions, 'cad').map(v => v.version_no),
    [2, 1]
  )

  // Default media selection picks only sendable items
  const defaultIds = selectDefaultSendableMediaIds(stageVersions[1].media)
  assert.deepEqual(defaultIds, ['m_cad_v2_1', 'm_cad_v2_video'])

  // Toggling unsendable item is a no-op
  const unsendableToggle = toggleSelectedNoticeMediaId(defaultIds, stageVersions[1].media[2])
  assert.deepEqual(unsendableToggle.nextIds, defaultIds)
  assert.equal(unsendableToggle.limitReached, false)

  // Toggling sendable item removes then re-adds
  const removed = toggleSelectedNoticeMediaId(defaultIds, stageVersions[1].media[0])
  assert.deepEqual(removed.nextIds, ['m_cad_v2_video'])
  const readded = toggleSelectedNoticeMediaId(removed.nextIds, stageVersions[1].media[0])
  assert.deepEqual(readded.nextIds, ['m_cad_v2_video', 'm_cad_v2_1'])

  // Cap at 20 items
  const manyMedia = Array.from({ length: 24 }, (_, idx) => ({
    id: `m_${idx + 1}`,
    sendable_to_live_chat: true,
  }))
  const capped = selectDefaultSendableMediaIds(manyMedia)
  assert.equal(capped.length, MAX_LIVE_CHAT_NOTICE_MEDIA)
  const overCap = toggleSelectedNoticeMediaId(capped, manyMedia[22])
  assert.equal(overCap.limitReached, true)
  assert.equal(overCap.nextIds.length, 20)

  // Plain Chinese unsendable reason (no raw code leaked)
  const zhReason = translateUnsendableMediaReason('UNSUPPORTED_MEDIA_URL', 'zh-CN')
  assert.match(zhReason, /暂不支持/)
  assert.equal(/UNSUPPORTED_MEDIA_URL/.test(zhReason), false)
})

test('duplicate send reminder, delivery status badges, copyable message+link, and queue row capsules behave accurately', () => {
  const notices: NoticeHistoryItem[] = [
    {
      delivery_id: VALID_DELIVERY_ID,
      status: 'sent',
      stage_bucket: 'cad',
      version_no: 2,
      created_at: '2026-12-30T08:00:00.000Z',
      delivered_at: '2026-12-30T08:00:12.000Z',
      last_error: null,
      crm_stage: '3d',
      attachment_count: 2,
      text_preview: 'Your 3D CAD design is ready.',
      recipient_email: 'sophia@atelier.com',
      medusa_customer_id: 'cus_01',
      operator_user_id: 'usr_1',
      operator_name: '林晓',
      can_retry: false,
      can_issue_notice_link: true,
      active_notice_link_expires_at: '2027-01-06T08:00:00.000Z',
      chat_message_id: 'msg_01',
    },
    {
      delivery_id: '22222222-3333-4444-8555-666666666666',
      status: 'cancelled',
      stage_bucket: 'sketch',
      version_no: 1,
      created_at: '2026-12-29T08:00:00.000Z',
      delivered_at: null,
      last_error: null,
      crm_stage: 'sketch',
      attachment_count: 1,
      text_preview: 'Sketch preview',
      recipient_email: 'sophia@atelier.com',
      medusa_customer_id: 'cus_01',
      operator_user_id: 'usr_1',
      operator_name: '林晓',
      can_retry: false,
      can_issue_notice_link: false,
      active_notice_link_expires_at: null,
      chat_message_id: null,
    },
  ]

  // Matches cad V2, ignores cancelled sketch V1, returns null for cad V1
  assert.equal(findPriorNoticeForStageVersion(notices, 'cad', 2)?.delivery_id, VALID_DELIVERY_ID)
  assert.equal(findPriorNoticeForStageVersion(notices, 'sketch', 1), null)
  assert.equal(findPriorNoticeForStageVersion(notices, 'cad', 1), null)

  // Delivery statuses
  assert.equal(translateNoticeDeliveryStatus('pending').zh, '发送中')
  assert.equal(translateNoticeDeliveryStatus('delivering').zh, '发送中')
  assert.equal(translateNoticeDeliveryStatus('sent').zh, '已送达 Live Chat')
  assert.equal(translateNoticeDeliveryStatus('failed').zh, '发送失败')
  assert.equal(translateNoticeDeliveryStatus('cancelled').zh, '已取消')

  // Stage labels
  assert.equal(formatNoticeStageLabel('cad', 'zh-CN'), '3D 稿')
  assert.equal(formatNoticeStageVersion('finished', 3, 'zh-CN'), '成品 V3')

  // Message + 7-day link builder & request_id contract validity
  const combined = buildNoticeMessageWithLink(
    'Hi! Your 3D design is ready to review.',
    'https://www.365d4u.com/account/messages/notice/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa'
  )
  assert.match(combined, /^Hi! Your 3D design is ready to review\./)
  assert.match(combined, /https:\/\/www\.365d4u\.com\/account\/messages\/notice\//)
  assert.equal(crmReference.safeParse(createNoticeRequestId(1700000000000, 'abcdef012345')).success, true)

  // Queue row Live Chat badge states
  const sendingBadge = resolveQueueRowLiveChatBadge({
    latest_chat_delivery: {
      delivery_id: VALID_DELIVERY_ID,
      status: 'delivering',
      stage_bucket: 'cad',
      version_no: 2,
      created_at: '2026-12-30T08:00:00.000Z',
      delivered_at: null,
      last_error: null,
    },
    live_chat_recipient_mode: 'single_account',
  })
  assert.equal(sendingBadge?.kind, 'sending')
  assert.equal(sendingBadge?.zh, 'Live Chat 发送中')

  const failedBadge = resolveQueueRowLiveChatBadge({
    latest_chat_delivery: {
      delivery_id: VALID_DELIVERY_ID,
      status: 'failed',
      stage_bucket: 'wax',
      version_no: 1,
      created_at: '2026-12-30T08:00:00.000Z',
      delivered_at: null,
      last_error: 'timeout',
    },
    live_chat_recipient_mode: 'single_account',
  })
  assert.equal(failedBadge?.kind, 'failed')
  assert.equal(failedBadge?.zh, 'Live Chat 发送失败')
  assert.equal(failedBadge?.clickable, true)

  const readyBadge = resolveQueueRowLiveChatBadge({
    latest_chat_delivery: null,
    live_chat_recipient_mode: 'multiple_accounts',
  })
  assert.equal(readyBadge?.kind, 'ready')
  assert.equal(readyBadge?.zh, '可直发 Live Chat')

  const noAccountBadge = resolveQueueRowLiveChatBadge({
    latest_chat_delivery: null,
    live_chat_recipient_mode: 'no_account',
  })
  assert.equal(noAccountBadge?.kind, 'no_account')
  assert.equal(noAccountBadge?.zh, '无官网账号（仅短链）')

  // Visible media count helper for Entry A
  assert.equal(
    countVisibleMediaInVersion([{ is_visible: true }, { is_visible: false }, { is_visible: true }]),
    2
  )
  assert.equal(countVisibleMediaInVersion([{ is_visible: false }]), 0)
})

test('StageLiveChatNoticeModal and wired entry files enforce zero backdrop-blur, zero technical jargon in copy, and preserve existing workflows', () => {
  const modalPath = path.join(ADMIN_SRC, 'components/orders/StageLiveChatNoticeModal.tsx')
  const stageMediaPath = path.join(ADMIN_SRC, 'components/orders/stage-media-manager.tsx')
  const detailSheetPath = path.join(ADMIN_SRC, 'components/orders/unified-order-detail-sheet.tsx')
  const progressPagePath = path.join(ADMIN_SRC, 'app/(console)/order-progress/page.tsx')

  for (const abs of [modalPath, stageMediaPath, detailSheetPath, progressPagePath]) {
    assert.equal(existsSync(abs), true, `Expected ${abs} to exist`)
    const src = readFileSync(abs, 'utf8')
    assert.equal(
      /backdrop-blur|backdrop-filter/i.test(src),
      false,
      `${path.basename(abs)} must never use backdrop-blur or backdrop-filter`
    )
  }

  const modalSrc = readFileSync(modalPath, 'utf8')
  const modalWithoutImports = modalSrc
    .split('\n')
    .filter(line => !line.trimStart().startsWith('import '))
    .join('\n')
  // Check that StageLiveChatNoticeModal (outside module import paths) has zero forbidden technical jargon
  assert.equal(
    /\b(?:Outbox|Webhook|BFF|R2|API|idempotency_key|Worker|PostgreSQL|Redis|JWT)\b/i.test(
      modalWithoutImports
    ),
    false,
    'StageLiveChatNoticeModal must not contain forbidden technical jargon'
  )
  // Also ensure wire field name medusa_customer_id is never rendered inside quoted UI copy
  const quotedCopy = Array.from(modalWithoutImports.matchAll(/(['"`])([^'"`]*)\1/g)).map(m => m[2])
  assert.equal(
    quotedCopy.some(text => /medusa_customer_id/i.test(text)),
    false,
    'StageLiveChatNoticeModal must not expose medusa_customer_id in UI copy'
  )

  // Key user-facing controls in StageLiveChatNoticeModal
  assert.equal(modalSrc.includes('发送阶段通知'), true)
  assert.equal(modalSrc.includes('将直发至客户官网 Live Chat，并自动同步留档到 CRM 收件箱（标「系统通知 — 订单进度」）'), true)
  assert.equal(modalSrc.includes('该客户暂未注册官网账号，无法直发 Live Chat'), true)
  assert.equal(modalSrc.includes('生成免登录进度链接并复制话术'), true)
  assert.equal(modalSrc.includes('发送至 Live Chat'), true)
  assert.equal(modalSrc.includes('复制短链'), true)
  assert.equal(modalSrc.includes('复制英文话术+短链'), true)
  assert.equal(modalSrc.includes('一键重试'), true)
  assert.equal(modalSrc.includes('复制聊天短链'), true)
  assert.equal(modalSrc.includes('本单通知记录'), true)

  // Entry A: StageMediaManager & UnifiedOrderDetailSheet
  const stageMediaSrc = readFileSync(stageMediaPath, 'utf8')
  assert.equal(stageMediaSrc.includes('发送阶段通知'), true)
  assert.equal(stageMediaSrc.includes('stage-send-notice-btn-'), true)

  const detailSrc = readFileSync(detailSheetPath, 'utf8')
  assert.equal(detailSrc.includes('StageLiveChatNoticeModal'), true)
  assert.equal(detailSrc.includes('Live Chat 阶段通知记录'), true)
  // Preserve existing quick progress link entry untouched
  assert.equal(detailSrc.includes('创建推进通知链接'), true)
  assert.equal(detailSrc.includes('detail-toggle-quick-progress-btn'), true)

  // Entry B: Order Progress Queue page
  const queueSrc = readFileSync(progressPagePath, 'utf8')
  assert.equal(queueSrc.includes('StageLiveChatNoticeModal'), true)
  assert.equal(queueSrc.includes('发 Live Chat 通知'), true)
  assert.equal(queueSrc.includes('resolveQueueRowLiveChatBadge'), true)
  // Preserve existing batch /track link generation untouched
  assert.equal(queueSrc.includes('generate-progress-link-btn'), true)
  assert.equal(queueSrc.includes('生成推进短链'), true)

  // Typecheck-level sanity for AdminOrderProgressNoticesResponse shape usage
  const _typeCheck: AdminOrderProgressNoticesResponse['recipient_resolution']['mode'] = 'single_account'
  assert.equal(_typeCheck, 'single_account')
})

test('isAdminOrderStageLiveChatNoticeEnabled defaults to false and enables only when explicitly "true"', () => {
  const prevEnv = process.env.NEXT_PUBLIC_ADMIN_ORDER_STAGE_LIVE_CHAT_NOTICE_ENABLED
  try {
    // Default (unset) -> false
    delete process.env.NEXT_PUBLIC_ADMIN_ORDER_STAGE_LIVE_CHAT_NOTICE_ENABLED
    assert.equal(isAdminOrderStageLiveChatNoticeEnabled(), false)
    assert.equal(isAdminOrderStageLiveChatNoticeEnabled(undefined), false)
    assert.equal(isAdminOrderStageLiveChatNoticeEnabled(''), false)
    assert.equal(isAdminOrderStageLiveChatNoticeEnabled('false'), false)
    assert.equal(isAdminOrderStageLiveChatNoticeEnabled('1'), false)
    assert.equal(isAdminOrderStageLiveChatNoticeEnabled('TRUE'), false)

    // Explicit "true" -> true
    assert.equal(isAdminOrderStageLiveChatNoticeEnabled('true'), true)
    process.env.NEXT_PUBLIC_ADMIN_ORDER_STAGE_LIVE_CHAT_NOTICE_ENABLED = 'true'
    assert.equal(isAdminOrderStageLiveChatNoticeEnabled(), true)

    // Explicit "false" via env -> false
    process.env.NEXT_PUBLIC_ADMIN_ORDER_STAGE_LIVE_CHAT_NOTICE_ENABLED = 'false'
    assert.equal(isAdminOrderStageLiveChatNoticeEnabled(), false)
  } finally {
    if (prevEnv === undefined) {
      delete process.env.NEXT_PUBLIC_ADMIN_ORDER_STAGE_LIVE_CHAT_NOTICE_ENABLED
    } else {
      process.env.NEXT_PUBLIC_ADMIN_ORDER_STAGE_LIVE_CHAT_NOTICE_ENABLED = prevEnv
    }
  }
})

test('all admin UI entry points and modal mounts are gated behind isAdminOrderStageLiveChatNoticeEnabled', () => {
  const stageMediaSrc = readFileSync(
    path.join(ADMIN_SRC, 'components/orders/stage-media-manager.tsx'),
    'utf8'
  )
  const detailSrc = readFileSync(
    path.join(ADMIN_SRC, 'components/orders/unified-order-detail-sheet.tsx'),
    'utf8'
  )
  const queueSrc = readFileSync(
    path.join(ADMIN_SRC, 'app/(console)/order-progress/page.tsx'),
    'utf8'
  )

  // StageMediaManager gates per-version "发送阶段通知" button
  assert.equal(stageMediaSrc.includes('isAdminOrderStageLiveChatNoticeEnabled()'), true)
  assert.equal(stageMediaSrc.includes('stageLiveChatNoticeEnabled && onOpenStageNotice'), true)

  // UnifiedOrderDetailSheet gates summary card, StageMediaManager callback, notice summary fetch, and modal mount
  assert.equal(detailSrc.includes('isAdminOrderStageLiveChatNoticeEnabled()'), true)
  assert.equal(detailSrc.includes('if (!stageLiveChatNoticeEnabled || !orderId) return'), true)
  assert.equal(
    /stageLiveChatNoticeEnabled\s*\?\s*\(\s*<div[^>]*detail-live-chat-notice-summary/s.test(detailSrc),
    true
  )
  assert.equal(
    /stageLiveChatNoticeEnabled\s*\?\s*\(\s*<StageLiveChatNoticeModal/s.test(detailSrc),
    true
  )

  // Order Progress page gates queue row Live Chat badges, send button, right-side container, and modal mount
  assert.equal(queueSrc.includes('isAdminOrderStageLiveChatNoticeEnabled()'), true)
  assert.equal(
    /const liveChatBadge = stageLiveChatNoticeEnabled\s*\?\s*resolveQueueRowLiveChatBadge\(order\)\s*:\s*null/.test(
      queueSrc
    ),
    true
  )
  assert.equal(
    /stageLiveChatNoticeEnabled\s*\?\s*\(\s*<Button[\s\S]*?queue-send-live-chat-btn-/.test(queueSrc),
    true
  )
  assert.equal(
    /stageLiveChatNoticeEnabled\s*\?\s*\(\s*<StageLiveChatNoticeModal/s.test(queueSrc),
    true
  )
  assert.equal(
    /progressPaymentEnabled\s*\|\|\s*stageLiveChatNoticeEnabled\s*\|\|\s*activeTab === 'pending'/.test(
      queueSrc
    ),
    true
  )
  assert.equal(
    /stageLiveChatNoticeEnabled\s*\?\s*\(\s*<BatchStageNoticeModal/s.test(queueSrc),
    true
  )
  assert.equal(queueSrc.includes('batch-stage-notice-btn'), true)
  assert.equal(queueSrc.includes('batch-stage-notice-limit-hint'), true)
})

test('proxy-guard allowlists all 5 batch progress-notices and email-retry routes with strict HTTP methods', () => {
  const VALID_BATCH_ID = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee'
  const VALID_EMAIL_ID = 'ffffffff-1111-4222-8333-444444444444'

  const routes: Array<{
    segments: string[]
    expectedPath: string
    allowedMethods: string[]
    rejectedMethods: string[]
    allowHeader: string
  }> = [
    {
      segments: ['unified-orders', 'progress-notices', 'batch', 'preview'],
      expectedPath: '/admin/unified-orders/progress-notices/batch/preview',
      allowedMethods: ['POST'],
      rejectedMethods: ['GET', 'PUT', 'PATCH', 'DELETE'],
      allowHeader: 'POST',
    },
    {
      segments: ['unified-orders', 'progress-notices', 'batch'],
      expectedPath: '/admin/unified-orders/progress-notices/batch',
      allowedMethods: ['POST'],
      rejectedMethods: ['GET', 'PUT', 'PATCH', 'DELETE'],
      allowHeader: 'POST',
    },
    {
      segments: ['unified-orders', 'progress-notices', 'batches', VALID_BATCH_ID],
      expectedPath: `/admin/unified-orders/progress-notices/batches/${VALID_BATCH_ID}`,
      allowedMethods: ['GET'],
      rejectedMethods: ['POST', 'PUT', 'PATCH', 'DELETE'],
      allowHeader: 'GET',
    },
    {
      segments: ['unified-orders', 'progress-notices', 'batches', VALID_BATCH_ID, 'notice-link'],
      expectedPath: `/admin/unified-orders/progress-notices/batches/${VALID_BATCH_ID}/notice-link`,
      allowedMethods: ['POST'],
      rejectedMethods: ['GET', 'PUT', 'PATCH', 'DELETE'],
      allowHeader: 'POST',
    },
    {
      segments: ['unified-orders', 'progress-notice-emails', VALID_EMAIL_ID, 'retry'],
      expectedPath: `/admin/unified-orders/progress-notice-emails/${VALID_EMAIL_ID}/retry`,
      allowedMethods: ['POST'],
      rejectedMethods: ['GET', 'PUT', 'PATCH', 'DELETE'],
      allowHeader: 'POST',
    },
  ]

  for (const route of routes) {
    const segRes = validateAdminProxySegments(route.segments)
    assert.equal(segRes.ok, true, `Expected ${route.segments.join('/')} to pass`)
    if (!segRes.ok) continue
    assert.equal(segRes.adminPath, route.expectedPath)

    for (const method of route.allowedMethods) {
      const mRes = validateAdminProxyMethod('unified-orders', segRes.adminPath, method)
      assert.equal(mRes.ok, true, `Expected ${method} ${segRes.adminPath} to be allowed`)
    }
    for (const badMethod of route.rejectedMethods) {
      const mRes = validateAdminProxyMethod('unified-orders', segRes.adminPath, badMethod)
      assert.equal(mRes.ok, false, `Expected ${badMethod} ${segRes.adminPath} to be rejected`)
      if (!mRes.ok) {
        assert.equal(mRes.status, 405)
        assert.equal(mRes.allow, route.allowHeader)
      }
    }
  }

  const blocked: string[][] = [
    ['unified-orders', 'progress-notices', 'batch', 'unknown'],
    ['unified-orders', 'progress-notices', 'batches', 'not-a-uuid'],
    ['unified-orders', 'progress-notices', 'batches', VALID_BATCH_ID, 'retry'],
    ['unified-orders', 'progress-notices', 'batches', VALID_BATCH_ID, 'notice-link', 'extra'],
    ['unified-orders', 'progress-notice-emails'],
    ['unified-orders', 'progress-notice-emails', VALID_EMAIL_ID],
    ['unified-orders', 'progress-notice-emails', 'bad-uuid', 'retry'],
    ['unified-orders', 'progress-notice-emails', VALID_EMAIL_ID, 'cancel'],
    ['unified-orders', 'progress-notice-emails', 'progress-notices'],
  ]
  for (const segs of blocked) {
    assert.equal(
      validateAdminProxySegments(segs).ok,
      false,
      `Expected ${JSON.stringify(segs)} to be blocked`
    )
  }
})

test('email notification toggles, edited address detection, no-account email-only fallback, and batch helpers behave accurately', () => {
  // Single account with enabled email template -> both Live Chat & Email default on
  const dualInit = resolveInitialNoticeChannels('single_account', {
    default_email: 'vip@atelier.com',
    default_email_source: 'billing',
    template_enabled: true,
    can_send_email_only: true,
  })
  assert.deepEqual(dualInit, {
    sendLiveChat: true,
    sendEmail: true,
    recipientEmail: 'vip@atelier.com',
    emailOnlyMode: false,
  })

  // Template disabled -> Email default off
  const disabledInit = resolveInitialNoticeChannels('single_account', {
    default_email: 'vip@atelier.com',
    default_email_source: 'account',
    template_enabled: false,
    can_send_email_only: false,
  })
  assert.equal(disabledInit.sendLiveChat, true)
  assert.equal(disabledInit.sendEmail, false)

  // No storefront account + can_send_email_only -> automatically enters email-only mode
  const noAccountEmailOnly = resolveInitialNoticeChannels('no_account', {
    default_email: 'guest@atelier.com',
    default_email_source: 'billing',
    template_enabled: true,
    can_send_email_only: true,
  })
  assert.deepEqual(noAccountEmailOnly, {
    sendLiveChat: false,
    sendEmail: true,
    recipientEmail: 'guest@atelier.com',
    emailOnlyMode: true,
  })

  // Edited email detection & validation
  assert.equal(isRecipientEmailEdited('VIP@atelier.com ', 'vip@atelier.com'), false)
  assert.equal(isRecipientEmailEdited('alt@atelier.com', 'vip@atelier.com'), true)
  assert.equal(isRecipientEmailEdited('', 'vip@atelier.com'), false)
  assert.equal(isValidRecipientEmail('alt@atelier.com'), true)
  assert.equal(isValidRecipientEmail('not-an-email'), false)

  // Dynamic button labels
  assert.equal(
    resolveSingleNoticeSubmitLabel({
      sendLiveChat: true,
      sendEmail: true,
      submitting: false,
      locale: 'zh-CN',
    }),
    '发送 Live Chat 并同步邮件'
  )
  assert.equal(
    resolveSingleNoticeSubmitLabel({
      sendLiveChat: true,
      sendEmail: false,
      submitting: false,
      locale: 'zh-CN',
    }),
    '仅发送至 Live Chat'
  )
  assert.equal(
    resolveSingleNoticeSubmitLabel({
      sendLiveChat: false,
      sendEmail: true,
      submitting: false,
      locale: 'zh-CN',
    }),
    '仅发送邮件通知'
  )

  // Batch count gating (2-5 ready, <2 too_few, >5 too_many)
  assert.equal(MAX_BATCH_STAGE_NOTICES, 5)
  assert.equal(resolveBatchSelectionState(1), 'too_few')
  assert.equal(resolveBatchSelectionState(2), 'ready')
  assert.equal(resolveBatchSelectionState(5), 'ready')
  assert.equal(resolveBatchSelectionState(6), 'too_many')
  assert.equal(
    resolveBatchNoticeSubmitLabel({
      count: 3,
      sendLiveChat: true,
      sendEmail: true,
      submitting: false,
      locale: 'zh-CN',
    }),
    '全部发送（3 单 · 聊天+汇总邮件）'
  )

  // Email delivery status mapping (only failed is retryable; uncertain warns against blind resend)
  assert.equal(translateEmailDeliveryStatus('waiting_live_chat').zh, '等待聊天送达')
  assert.equal(translateEmailDeliveryStatus('waiting_live_chat', { isBatch: true }).zh, '等待全员送达')
  assert.equal(translateEmailDeliveryStatus('queued').zh, '排队发送中')
  assert.equal(translateEmailDeliveryStatus('sent').zh, '已发送')
  assert.equal(translateEmailDeliveryStatus('failed').canRetry, true)
  assert.equal(translateEmailDeliveryStatus('uncertain').canRetry, false)
  assert.match(translateEmailDeliveryStatus('uncertain').zh, /不可盲重发/)
  assert.equal(isEmailDeliveryInProgress('waiting_live_chat'), true)
  assert.equal(isEmailDeliveryInProgress('queued'), true)
  assert.equal(isEmailDeliveryInProgress('sent'), false)
  assert.equal(isChatDeliveryInProgress('delivering'), true)
  assert.equal(isChatDeliveryInProgress('sent'), false)
  assert.equal(
    isStageBatchResponse({
      batch_id: VALID_DELIVERY_ID,
      status: 'pending',
      items: [
        {
          order_id: VALID_ORDER_ID,
          order_no: '200001',
          stage_bucket: 'cad',
          version_no: 1,
          delivery_id: VALID_DELIVERY_ID,
          status: 'pending',
        },
      ],
      email_delivery: null,
      notice_url: null,
      notice_expires_at: null,
      summary_sms_text: null,
      deduplicated: false,
    }),
    true
  )
})

test('BatchStageNoticeModal enforces zero backdrop-blur, zero technical jargon, and never logs notice URLs', () => {
  const batchModalPath = path.join(ADMIN_SRC, 'components/orders/BatchStageNoticeModal.tsx')
  assert.equal(existsSync(batchModalPath), true)
  const src = readFileSync(batchModalPath, 'utf8')
  assert.equal(/backdrop-blur|backdrop-filter/i.test(src), false)
  assert.equal(/console\.(?:log|info|debug|warn|error)\s*\(/i.test(src), false)

  const withoutImports = src
    .split('\n')
    .filter(line => !line.trimStart().startsWith('import '))
    .join('\n')
  assert.equal(
    /\b(?:Outbox|SMTP|Webhook|BFF|R2|API|idempotency_key|Worker|PostgreSQL|Redis|JWT|UUID|Graphile)\b/i.test(
      withoutImports
    ),
    false,
    'BatchStageNoticeModal must not expose technical jargon'
  )

  assert.equal(src.includes('同步发送 1 封汇总邮件'), true)
  assert.equal(src.includes('仅本次通知使用，不会修改客户档案邮箱；收件人可通过邮件内链接查看本次进度'), true)
  assert.equal(src.includes('重试本单'), true)
  assert.equal(src.includes('复制直达短链'), true)
  assert.equal(src.includes('复制汇总英文话术'), true)
  assert.equal(src.includes('batch-multi-account-confirm-checkbox'), true)
})

test('Manual launch dialog supports 1-order, 2-5-order, and >5-order stage notice actions gated by stageLiveChatNoticeEnabled', () => {
  assert.equal(resolveManualStageNoticeState(0), 'none')
  assert.equal(resolveManualStageNoticeState(1), 'single')
  assert.equal(resolveManualStageNoticeState(2), 'batch')
  assert.equal(resolveManualStageNoticeState(5), 'batch')
  assert.equal(resolveManualStageNoticeState(6), 'too_many')
  assert.equal(resolveManualStageNoticeState(20), 'too_many')

  const progressPagePath = path.join(ADMIN_SRC, 'app/(console)/order-progress/page.tsx')
  const pageSrc = readFileSync(progressPagePath, 'utf8')

  // Must remain zero backdrop-blur
  assert.equal(/backdrop-blur|backdrop-filter/i.test(pageSrc), false)

  // Subtitle aligned for stage notice + progress link when enabled
  assert.equal(
    pageSrc.includes('搜索任意客户或精确订单号，选择同一客户订单发送阶段通知或生成推进短链。'),
    true
  )

  // Manual launch footer gated by stageLiveChatNoticeEnabled via resolveManualStageNoticeState
  assert.equal(
    /const manualNoticeState = stageLiveChatNoticeEnabled\s*\?\s*resolveManualStageNoticeState\(orderedManualDrafts\.length\)\s*:\s*'none'/.test(
      pageSrc
    ),
    true
  )
  assert.equal(pageSrc.includes('manual-stage-notice-btn'), true)
  assert.equal(pageSrc.includes('发阶段通知'), true)
  assert.equal(pageSrc.includes('manual-batch-stage-notice-btn'), true)
  assert.equal(pageSrc.includes('manual-stage-notice-disabled-btn'), true)
  assert.equal(pageSrc.includes('manual-stage-notice-limit-hint'), true)
  assert.equal(
    pageSrc.includes('阶段通知单次最多 ${MAX_BATCH_STAGE_NOTICES} 单，推进短链支持 1–${PROGRESS_LINK_MAX_ITEMS} 单'),
    true
  )

  // Preserves manual progress link generation untouched
  assert.equal(pageSrc.includes('manual-generate-btn'), true)
  assert.equal(pageSrc.includes('handleGenerateFromManual'), true)

  // BatchStageNoticeModal receives explicit orderIds (supports both queue and manual dialog)
  assert.equal(pageSrc.includes('orderIds={batchStageNoticeModal.orderIds}'), true)
})
