import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import {
  ContractErrorCode,
  ContractValidationError,
  DEFAULT_GENERIC_CUSTOM_JEWELRY_SKU,
  POLICY_A_CUMULATIVE,
  POLICY_B_DEFAULT,
  UNIFIED_INVOICE_TOKEN_PREFIX,
  isUnifiedInvoiceToken,
  parseUnifiedInvoiceDisplayId,
  assertApproveStageOverrideRequest,
  assertCancelCustomOrderRequest,
  assertCreateCombinedPaymentCardRequest,
  assertCreateCustomOrderDraftRequest,
  assertCustomOrderDomainWebhookEvent,
  assertExecuteCombinedPaymentCardRequest,
  assertOrderPaidQueueEventV11,
  assertPhysicalJewelryAnchor,
  assertRecordPaymentTrancheRequest,
  assertRefineCustomOrderSpecsRequest,
  assertReviewArtifactRequest,
  assertArtifactReviewBody,
  assertShipCustomOrderRequest,
  assertReviseCustomQuoteRequest,
  assertSubmitArtifactRequest,
  assertThresholdPolicyTemplate,
  assertValidOrderTransition,
  createDefaultGenericJewelryAnchor,
  formatCentsToMajorString,
  formatCentsUsd,
  requiresOceanLimitWaiver,
  validatePhysicalJewelryAnchor,
} from '../src/index'

describe('Unified invoice payment tokens', () => {
  const digest = 'k8xQ2mN9pL4vR7tW3yB6zF1h'
  it('round-trips canonical positive display IDs and base64url digests', () => {
    assert.equal(UNIFIED_INVOICE_TOKEN_PREFIX, 'inv_')
    assert.equal(parseUnifiedInvoiceDisplayId('inv_8d6.' + digest), 10842)
    for (const id of [1, 35, 36, 200005, Number.MAX_SAFE_INTEGER]) {
      const token = 'inv_' + id.toString(36) + '.' + '_-'.repeat(12)
      assert.equal(isUnifiedInvoiceToken(token), true)
      assert.equal(parseUnifiedInvoiceDisplayId(token), id)
    }
  })

  it('rejects noncanonical IDs, malformed digests and payment card tokens even with an inv_ prefix', () => {
    for (const token of [
      undefined, null, 1, ['inv_8d6.' + digest], 'inv_' + 'A'.repeat(39), 'mo_abc1234', 'a'.repeat(64),
      ...['', '0', '01', '-1', '8D6', '1.', 'a_', (Number.MAX_SAFE_INTEGER + 1).toString(36), 'z'.repeat(99)]
        .map(id => 'inv_' + id + '.' + digest),
      'INV_1.' + digest, 'inv_1.' + digest.slice(1), 'inv_1.' + digest + 'a',
      'inv_1.' + digest + '\n', 'inv_1.' + digest.slice(1) + '=', 'inv_1/' + digest,
    ]) {
      assert.equal(isUnifiedInvoiceToken(token), false)
      assert.equal(parseUnifiedInvoiceDisplayId(token), null)
    }
  })
})

describe('Fixed payment card amounts', () => {
  const item = { custom_order_id: 'co_a', item_kind: 'active_order_balance', suggested_amount_cents: 500 }
  const issue = (fields: object) => assertCreateCombinedPaymentCardRequest({
    customer_email: 'vip@example.com', created_by_staff_id: 'staff', items: [{ ...item, ...fields }],
  })
  const pay = { card_id: 'card', selected_order_ids: ['co_a'], payment_mode: 'partial',
    payment_provider: 'paypal_ppcp', idempotency_key: 'pay' }
  const disabled = { code: ContractErrorCode.COMBINED_CARD_ITEM_INVALID, httpStatus: 400, message: /amount editing is disabled/ }

  it('locks every issued amount and preserves the independent deselection flag', () => {
    assert.equal(issue({}).items[0].allow_amount_edit, false)
    const locked = issue({ allow_amount_edit: false, allow_customer_deselect: false }).items[0]
    assert.equal(locked.allow_amount_edit, false)
    assert.equal(locked.allow_customer_deselect, false)
    assert.equal(locked.suggested_amount_cents, 500)
    assert.throws(() => issue({ allow_amount_edit: true }), disabled)
  })

  it('accepts legacy empty maps but rejects every amount override including the issued amount', () => {
    assert.deepEqual(assertExecuteCombinedPaymentCardRequest(pay), pay)
    assert.deepEqual(assertExecuteCombinedPaymentCardRequest({ ...pay, amount_overrides_cents: {} }), pay)
    for (const amount_overrides_cents of [{ co_a: 1 }, { co_a: 500 }, { other: 600 }, { co_a: null }, [], null, '']) {
      assert.throws(() => assertExecuteCombinedPaymentCardRequest({ ...pay, amount_overrides_cents }), disabled)
    }
  })
})

const validAnchor = createDefaultGenericJewelryAnchor({
  physical_product_id: 'prod_custom_generic_01',
  physical_variant_id: 'variant_custom_generic_01',
})

describe('@d4u/contracts — iOS 3.1.3(e) Physical Jewelry Compliance', () => {
  it('accepts valid generic custom jewelry physical anchor with default SKU', () => {
    assert.equal(validAnchor.physical_sku, DEFAULT_GENERIC_CUSTOM_JEWELRY_SKU)
    assert.equal(validAnchor.requires_shipping, true)
    assert.equal(validAnchor.is_billable_digital_good, false)
    assert.equal(validAnchor.product_classification, 'physical_custom_jewelry')
    const res = validatePhysicalJewelryAnchor(validAnchor)
    assert.equal(res.ok, true)
  })

  it('rejects bare invoices missing physical SKU or product/variant IDs', () => {
    assert.throws(
      () => assertPhysicalJewelryAnchor(null),
      (err: unknown) =>
        err instanceof ContractValidationError &&
        err.code === ContractErrorCode.PHYSICAL_ANCHOR_REQUIRED &&
        err.httpStatus === 422
    )
    assert.throws(
      () =>
        assertPhysicalJewelryAnchor({
          ...validAnchor,
          physical_sku: '   ',
        }),
      (err: unknown) =>
        err instanceof ContractValidationError &&
        err.code === ContractErrorCode.PHYSICAL_ANCHOR_REQUIRED
    )
  })

  it('rejects requires_shipping: false and digital goods strictly', () => {
    assert.throws(
      () =>
        assertPhysicalJewelryAnchor({
          ...validAnchor,
          requires_shipping: false,
        }),
      (err: unknown) =>
        err instanceof ContractValidationError &&
        err.code === ContractErrorCode.PHYSICAL_ANCHOR_SHIPPING_REQUIRED &&
        err.httpStatus === 422
    )
    assert.throws(
      () =>
        assertPhysicalJewelryAnchor({
          ...validAnchor,
          is_billable_digital_good: true,
        }),
      (err: unknown) =>
        err instanceof ContractValidationError &&
        err.code === ContractErrorCode.DIGITAL_GOOD_FORBIDDEN &&
        err.httpStatus === 422
    )
    assert.throws(
      () =>
        assertPhysicalJewelryAnchor({
          ...validAnchor,
          product_classification: 'digital_design_service',
        }),
      (err: unknown) =>
        err instanceof ContractValidationError &&
        err.code === ContractErrorCode.INVALID_PRODUCT_CLASSIFICATION
    )
  })
})

describe('@d4u/contracts — Lifecycle, Artifact Dual-Channel Review, Payment & Events', () => {
  it('validates draft creation with estimated price, default Policy B, and physical anchor', () => {
    const draft = assertCreateCustomOrderDraftRequest({
      origin: 'crm_draft',
      customer_email: 'VIP@Example.COM',
      title: '18K Custom Halo Diamond Ring',
      estimated_product_total_cents: 150_000,
      shipping_fee_cents: 3_500,
      intended_deposit_cents: 10_000,
      physical_anchor: validAnchor,
    })
    assert.equal(draft.customer_email, 'vip@example.com')
    assert.equal(draft.currency_code, 'usd')
    assert.equal(draft.threshold_policy.policy_id, POLICY_B_DEFAULT.policy_id)
    assert.equal(draft.estimated_product_total_cents, 150_000)
  })

  it('rejects non-integer float cents across money & draft inputs', () => {
    assert.throws(
      () =>
        assertCreateCustomOrderDraftRequest({
          origin: 'storefront_self',
          customer_email: 'a@b.com',
          title: 'Ring',
          estimated_product_total_cents: 1500.5,
          physical_anchor: validAnchor,
        }),
      (err: unknown) =>
        err instanceof ContractValidationError &&
        err.code === ContractErrorCode.INVALID_AMOUNT_CENTS
    )
    assert.equal(formatCentsToMajorString(153_500), '1535.00')
    assert.equal(formatCentsUsd(5_005), '$50.05')
  })

  it('normalizes shipment metadata and enforces absolute HTTP tracking and audit note boundaries', () => {
    const base = { shipping_carrier: ' Courier ', tracking_number: ' 123 ' }
    assert.deepEqual(assertShipCustomOrderRequest(base), { shipping_carrier: 'Courier', tracking_number: '123', tracking_url: null })
    for (const url of ['bad', 'https:host', '//example.test', 'javascript:alert(1)', 'data:text/plain,x', 'https://',
      'https://user:pass@example.test', 'https://example.test/' + 'x'.repeat(501)]) {
      assert.throws(() => assertShipCustomOrderRequest({ ...base, tracking_url: url }))
    }
    for (const props of [{ shipping_carrier: '  ' }, { shipping_carrier: 'x'.repeat(81) },
      { tracking_number: false }, { tracking_number: 'x'.repeat(121) }]) assert.throws(() => assertShipCustomOrderRequest({ ...base, ...props }))
    for (const tracking_url of ['http://example.test/1', 'https://example.test/?id=1']) {
      assert.equal(assertShipCustomOrderRequest({ ...base, tracking_url }).tracking_url, tracking_url)
    }
    assert.deepEqual(assertArtifactReviewBody({ decision: 'approved' }, 'customer_self'), { decision: 'approved' })
    assert.throws(() => assertArtifactReviewBody({ decision: 'invalid' }, 'customer_self'))
    assert.throws(() => assertArtifactReviewBody({ decision: 'approved', review_note: 'x'.repeat(1001) }, 'staff_proxy'))
    assert.throws(() => assertArtifactReviewBody({ decision: 'revision_requested', review_note: '  ' }, 'customer_self'))
  })

  it('enforces dual-channel artifact review audit for staff_proxy', () => {
    // Customer self-review passes without staff fields
    const customerReview = assertReviewArtifactRequest({
      custom_order_id: 'co_1',
      artifact_id: 'art_1',
      stage_no: 2,
      decision: 'approved',
      actor_type: 'customer',
      customer_id: 'cus_1',
    })
    assert.equal(customerReview.actor_type, 'customer')

    // staff_proxy missing acted_by_staff_id -> rejected
    assert.throws(
      () =>
        assertReviewArtifactRequest({
          custom_order_id: 'co_1',
          artifact_id: 'art_1',
          stage_no: 2,
          decision: 'approved',
          actor_type: 'staff_proxy',
          evidence_note: 'Customer said OK on WhatsApp',
        }),
      (err: unknown) =>
        err instanceof ContractValidationError &&
        err.code === ContractErrorCode.STAFF_PROXY_AUDIT_REQUIRED
    )

    // staff_proxy missing both evidence_note and crm_message_ref -> rejected
    assert.throws(
      () =>
        assertReviewArtifactRequest({
          custom_order_id: 'co_1',
          artifact_id: 'art_1',
          stage_no: 2,
          decision: 'approved',
          actor_type: 'staff_proxy',
          acted_by_staff_id: 'staff_7',
        }),
      (err: unknown) =>
        err instanceof ContractValidationError &&
        err.code === ContractErrorCode.STAFF_PROXY_AUDIT_REQUIRED
    )

    // staff_proxy with acted_by_staff_id + crm_message_ref -> accepted
    const proxyReview = assertReviewArtifactRequest({
      custom_order_id: 'co_1',
      artifact_id: 'art_1',
      stage_no: 2,
      decision: 'approved',
      actor_type: 'staff_proxy',
      acted_by_staff_id: 'staff_7',
      crm_message_ref: 'respond_msg_9981',
    })
    assert.equal(proxyReview.acted_by_staff_id, 'staff_7')
    assert.equal(proxyReview.crm_message_ref, 'respond_msg_9981')
  })

  it('validates payment tranche with automatic >= $1,000 Ocean limit flag & idempotency key', () => {
    assert.equal(requiresOceanLimitWaiver(99_999), false)
    assert.equal(requiresOceanLimitWaiver(100_000), true)

    const underLimit = assertRecordPaymentTrancheRequest({
      custom_order_id: 'co_1',
      amount_cents: 50_000,
      payment_mode: 'partial',
      payment_provider: 'ocean_card',
      idempotency_key: 'idem_001',
    })
    assert.equal(underLimit.requires_ocean_limit_waiver, false)

    const atLimit = assertRecordPaymentTrancheRequest({
      custom_order_id: 'co_1',
      amount_cents: 100_000,
      payment_mode: 'installment',
      payment_provider: 'klarna',
      installment_metadata: {
        bnpl_provider: 'klarna',
        installment_count: 4,
        merchant_settled_full_upfront: true,
      },
      idempotency_key: 'idem_002',
    })
    assert.equal(atLimit.requires_ocean_limit_waiver, true)

    assert.throws(
      () =>
        assertRecordPaymentTrancheRequest({
          custom_order_id: 'co_1',
          amount_cents: 10_000,
          payment_mode: 'partial',
          payment_provider: 'paypal_ppcp',
          idempotency_key: '',
        }),
      (err: unknown) =>
        err instanceof ContractValidationError &&
        err.code === ContractErrorCode.IDEMPOTENCY_KEY_REQUIRED
    )
  })

  it('validates transitions, overrides, revisions, artifacts, cancellations and combined cards', () => {
    assertValidOrderTransition('draft', 'paid_pending_onboarding')
    assertValidOrderTransition('in_3d_design', 'in_production')
    assert.throws(
      () => assertValidOrderTransition('completed', 'cancelled'),
      (err: unknown) =>
        err instanceof ContractValidationError &&
        err.code === ContractErrorCode.INVALID_ORDER_TRANSITION
    )

    assertThresholdPolicyTemplate(POLICY_A_CUMULATIVE)
    assertSubmitArtifactRequest({
      custom_order_id: 'co_1',
      stage_no: 1,
      kind: 'concept_sketch',
      title: 'Sketch v1',
      media_urls: ['https://cdn.365d4u.com/sketch-1.png'],
      uploaded_by_staff_id: 'designer_1',
    })
    assertReviseCustomQuoteRequest({
      custom_order_id: 'co_1',
      revised_by_staff_id: 'staff_1',
      new_product_total_cents: 200_000,
      revision_reason: 'Upgraded center diamond to 2ct',
    })
    assertApproveStageOverrideRequest({
      custom_order_id: 'co_1',
      target_stage_no: 3,
      approved_by_staff_id: 'mgr_1',
      override_reason: 'VIP repeat customer confirmed wire incoming',
    })
    assertCancelCustomOrderRequest({
      custom_order_id: 'co_1',
      cancelled_by_actor: 'customer',
      actor_id: 'cus_1',
      cancellation_reason: 'Changed mind after concept sketch',
    })
    assertCreateCombinedPaymentCardRequest({
      customer_email: 'vip@example.com',
      created_by_staff_id: 'staff_1',
      items: [
        {
          custom_order_id: 'co_1',
          item_kind: 'new_draft_deposit',
          suggested_amount_cents: 10_000,
        },
        {
          custom_order_id: 'co_2',
          item_kind: 'active_order_balance',
          suggested_amount_cents: 45_000,
        },
      ],
    })
    assertExecuteCombinedPaymentCardRequest({
      card_id: 'card_1',
      selected_order_ids: ['co_1'],
      payment_mode: 'partial',
      payment_provider: 'paypal_ppcp',
      idempotency_key: 'exec_1',
    })
  })

  it('validates backward-compatible order_paid v1.1 and CRM/OMS domain webhook events', () => {
    const emptyAddress = {
      firstName: 'Ada',
      lastName: 'Lovelace',
      address1: '1 Main St',
      address2: '',
      company: '',
      city: 'Los Angeles',
      country: 'US',
      state: 'CA',
      postCode: '90001',
      phone: '555-0100',
    }

    const legacyV10 = assertOrderPaidQueueEventV11({
      email: 'ada@example.com',
      transaction_id: 'cap_123',
      paypal_transaction_id: 'cap_123',
      ocean_transaction_id: '',
      order_no: '200101',
      pay_time: '2026-12-09 10:00:00',
      shipping: emptyAddress,
      billing: emptyAddress,
      amount: 400,
      method: 'ppcp-gateway',
      source_type: 'Respond',
      order_date: '2026-12-08 09:00:00',
    })
    assert.equal(legacyV10.order_no, '200101')
    assert.equal(legacyV10.event_schema_version, undefined)

    const v11 = assertOrderPaidQueueEventV11({
      ...legacyV10,
      event_schema_version: '1.1',
      order_kind: 'custom_tranche',
      custom_order_id: 'co_88',
      custom_order_no: 'CO-20261209-0088',
      payment_tranche_id: 'tr_01',
      batch_payment_id: 'batch_09',
      paid_ratio_bps: 10_000,
      is_fully_paid: true,
    })
    assert.equal(v11.event_schema_version, '1.1')
    assert.equal(v11.order_kind, 'custom_tranche')
    assert.equal(v11.paid_ratio_bps, 10_000)
    assert.equal(assertOrderPaidQueueEventV11({ ...v11, paid_ratio_bps: 11_000 }).paid_ratio_bps, 11_000)
    const invalidEvent = { code: ContractErrorCode.INVALID_EVENT_PAYLOAD }
    assert.throws(() => assertOrderPaidQueueEventV11({ ...v11, order_kind: undefined, is_fully_paid: false }), invalidEvent)
    assert.throws(() => assertOrderPaidQueueEventV11({ ...v11, paid_ratio_bps: 5_000 }), invalidEvent)
    for (const field of ['custom_order_id', 'custom_order_no', 'payment_tranche_id', 'batch_payment_id', 'paid_ratio_bps', 'is_fully_paid'] as const) {
      for (const order_kind of [undefined, 'standard', 'invoice']) {
        assert.throws(() => assertOrderPaidQueueEventV11({ ...legacyV10, order_kind, [field]: v11[field] }), invalidEvent)
      }
    }
    for (const is_fully_paid of [undefined, false, 1, 'true']) {
      assert.throws(() => assertOrderPaidQueueEventV11({ ...v11, is_fully_paid }), { code: ContractErrorCode.INVALID_EVENT_PAYLOAD })
    }

    const webhook = assertCustomOrderDomainWebhookEvent({
      event_id: 'evt_01',
      event_type: 'custom_order.stage_unlocked',
      event_schema_version: '1.0',
      occurred_at: '2026-12-09T02:00:00Z',
      idempotency_key: 'idem_evt_01',
      custom_order_id: 'co_88',
      custom_order_no: 'CO-20261209-0088',
      customer_email: 'ada@example.com',
      payload: {
        unlocked_stage_no: 3,
        unlocked_stage_code: 'PRODUCTION',
        new_order_status: 'in_production',
        release_mode: 'auto_threshold_met',
        threshold_cents: 85_000,
        total_paid_cents: 85_000,
      },
    })
    const revised = {
      ...webhook, event_type: 'custom_order.quote_revised',
      payload: {
        revision_id: 'rev2', revision_no: 2, previous_product_total_cents: 80_000, new_product_total_cents: 70_000,
        previous_shipping_fee_cents: 0, new_shipping_fee_cents: 0,
        previous_grand_total_cents: 80_000, new_grand_total_cents: 70_000,
        total_paid_cents: 80_000, remaining_balance_cents: 0, current_unlocked_stage: 2,
        revised_by_staff_id: 'staff', revision_reason: 'Reduced quote', overpaid_cents: 10_000, requires_refund_review: true,
      },
    }
    assert.doesNotThrow(() => assertCustomOrderDomainWebhookEvent(revised))
    assert.throws(() => assertCustomOrderDomainWebhookEvent({ ...revised, payload: { ...revised.payload, requires_refund_review: false } }),
      { code: ContractErrorCode.INVALID_EVENT_PAYLOAD })
    const settled = { ...webhook, event_type: 'custom_order.fully_paid', payload: { grand_total_cents: 500, total_paid_cents: 500, currency_code: 'usd' } }
    assert.doesNotThrow(() => assertCustomOrderDomainWebhookEvent(settled))
    assert.throws(() => assertCustomOrderDomainWebhookEvent({ ...settled, payload: { ...settled.payload, total_paid_cents: 499 } }))
    const refund = { ...webhook, event_type: 'custom_order.refund_recorded', payload: { tranche_id: 'tr', refund_id: 'rf', amount_cents: 100, currency_code: 'usd' } }
    assert.doesNotThrow(() => assertCustomOrderDomainWebhookEvent(refund))
    assert.throws(() => assertCustomOrderDomainWebhookEvent({ ...refund, payload: { ...refund.payload, amount_cents: -1 } }))
    assert.equal(webhook.event_type, 'custom_order.stage_unlocked')
  })
})

describe('Draft, refund and payment card boundaries', () => {
  const draft = {
    origin: 'crm_draft', customer_email: 'vip@example.com', title: 'Ring',
    estimated_product_total_cents: 150_000, physical_anchor: validAnchor,
  }

  it('projects only validated draft fields and specs', () => {
    const validated = assertCreateCustomOrderDraftRequest({
      ...draft, origin_channel: 'crm_draft', customer_id: ' c1 ', created_by_staff_id: ' staff ',
      note: ' ring ', crm_conversation_id: ' chat ', status: 'completed', total_paid_cents: 999_999,
      specs: { metal_type: ' gold ', hidden: true, reference_image_urls: ['https://example.com/ring.jpg'], custom_attributes: { count: 3 } },
      custom_stage_thresholds_cents: { stage_2_cents: 45_000, hidden: true },
    })
    assert.equal('status' in validated, false)
    assert.equal('total_paid_cents' in validated, false)
    assert.equal(validated.customer_id, 'c1')
    assert.equal(validated.note, 'ring')
    assert.equal(validated.crm_conversation_id, 'chat')
    assert.equal(validated.created_by_staff_id, 'staff')
    assert.deepEqual(validated.specs, { metal_type: 'gold', reference_image_urls: ['https://example.com/ring.jpg'], custom_attributes: { count: 3 } })
    assert.deepEqual(validated.custom_stage_thresholds_cents, { stage_2_cents: 45_000 })
    for (const key of ['customer_id', 'created_by_staff_id', 'note', 'crm_conversation_id', 'customer_name', 'crm_staff_id']) {
      assert.throws(() => assertCreateCustomOrderDraftRequest({ ...draft, [key]: 9 }), { code: ContractErrorCode.INVALID_DRAFT_REQUEST })
    }
    for (const specs of [[], { metal_type: false }, { custom_attributes: { nested: {} } }, { reference_image_urls: ['invalid'] }]) {
      assert.throws(() => assertCreateCustomOrderDraftRequest({ ...draft, specs }), { code: ContractErrorCode.INVALID_SPECS_REQUEST })
    }
  })

  it('accepts explicit deletion of known spec fields only when refining an order', () => {
    const fields = { engraving_text: null, reference_image_urls: null, custom_attributes: null }
    const patch = assertRefineCustomOrderSpecsRequest({ custom_order_id: 'co_1', updated_by_staff_id: 'staff',
      specs: { ...fields, unknown: null }, note: null })
    assert.deepEqual(patch.specs, fields)
    assert.equal(patch.note, null)
    for (const key of Object.keys(fields)) {
      assert.throws(() => assertCreateCustomOrderDraftRequest({ ...draft, specs: { [key]: null } }),
        { code: ContractErrorCode.INVALID_SPECS_REQUEST })
    }
  })

  it('binds policy selection to a staff CRM draft and protects reserved template IDs', () => {
    for (const overrides of [{ threshold_policy: POLICY_B_DEFAULT }, { custom_stage_thresholds_cents: { stage_1_cents: 0 } }]) {
      for (const origin of ['app_self', 'storefront_self']) {
        assert.throws(() => assertCreateCustomOrderDraftRequest({ ...draft, origin, created_by_staff_id: 'staff', ...overrides }), { code: ContractErrorCode.INVALID_DRAFT_REQUEST })
        assert.throws(() => assertCreateCustomOrderDraftRequest({ ...draft, origin_channel: origin, created_by_staff_id: 'staff', ...overrides }), { code: ContractErrorCode.INVALID_DRAFT_REQUEST })
      }
      assert.throws(() => assertCreateCustomOrderDraftRequest({ ...draft, ...overrides }), { code: ContractErrorCode.INVALID_DRAFT_REQUEST })
    }
    for (const policy of [POLICY_B_DEFAULT, POLICY_A_CUMULATIVE]) {
      assert.ok(Object.isFrozen(policy) && Object.isFrozen(policy.allow_stage_override_for_stages))
      assert.equal(assertThresholdPolicyTemplate({ ...policy }), policy)
      assert.throws(() => assertThresholdPolicyTemplate({ ...policy, stage_3_ratio_bps: 0 }), { code: ContractErrorCode.INVALID_THRESHOLD_POLICY })
      assert.throws(() => assertCreateCustomOrderDraftRequest({
        ...draft, created_by_staff_id: 'staff', threshold_policy: { ...policy, fixed_deposit_cents: 0 },
      }), { code: ContractErrorCode.INVALID_THRESHOLD_POLICY })
    }
    assert.throws(() => assertPhysicalJewelryAnchor({ ...validAnchor, is_generic_fallback: 'false' }), { code: ContractErrorCode.PHYSICAL_ANCHOR_REQUIRED })
  })

  it('authorizes explicit refund amounts only for staff with a complete audit', () => {
    const request = {
      custom_order_id: 'co_1', cancelled_by_actor: 'staff', actor_id: 's', cancellation_reason: 'Requested cancellation',
      approved_refund_cents: 0, refund_approved_by_staff_id: 'finance', refund_decision_note: 'Approved based on production cost',
    }
    assert.equal(assertCancelCustomOrderRequest(request).approved_refund_cents, 0)
    const customer = { custom_order_id: 'co_1', cancelled_by_actor: 'customer', actor_id: 'buyer', cancellation_reason: 'Requested' }
    for (const field of ['refund_approved_by_staff_id', 'refund_decision_note']) {
      assert.throws(() => assertCancelCustomOrderRequest({ ...customer, [field]: 'forged' }), { code: ContractErrorCode.INVALID_CANCELLATION_REQUEST })
    }
    for (const fields of [{ cancelled_by_actor: 'customer' }, { refund_decision_note: ' ' }, { refund_approved_by_staff_id: undefined }]) {
      assert.throws(() => assertCancelCustomOrderRequest({ ...request, ...fields }), { code: ContractErrorCode.INVALID_CANCELLATION_REQUEST })
    }
  })

  it('requires boolean values for payment, acknowledgement and override decisions', () => {
    const item = { custom_order_id: 'co_a', item_kind: 'active_order_balance', suggested_amount_cents: 500 }
    const card = { customer_email: 'vip@example.com', created_by_staff_id: 'staff' }
    const revise = { custom_order_id: 'co_a', revised_by_staff_id: 'staff', revision_reason: 'Resize', new_product_total_cents: 500 }
    const override = { custom_order_id: 'co_a', target_stage_no: 4, approved_by_staff_id: 'staff', override_reason: 'Approved' }
    const payment = { payment_mode: 'partial', payment_provider: 'paypal_ppcp', idempotency_key: 'pay' }
    for (const value of ['false', 1, null]) {
      for (const field of ['allow_customer_deselect', 'allow_amount_edit']) {
        assert.throws(() => assertCreateCombinedPaymentCardRequest({ ...card, items: [{ ...item, [field]: value }] }),
          { code: ContractErrorCode.COMBINED_CARD_ITEM_INVALID })
      }
      assert.throws(() => assertReviseCustomQuoteRequest({ ...revise, customer_acknowledged: value }), { code: ContractErrorCode.INVALID_QUOTE_REVISION })
      for (const field of ['request_final_shipment_override', 'allow_final_shipment_override']) {
        assert.throws(() => assertApproveStageOverrideRequest({ ...override, request_final_shipment_override: true, allow_final_shipment_override: true, [field]: value }),
          { code: ContractErrorCode.OVERRIDE_AUDIT_REQUIRED })
      }
      assert.throws(() => assertRecordPaymentTrancheRequest({ ...payment, custom_order_id: 'co_a', amount_cents: 500, no_ocean_limit_waiver_granted: value }),
        { code: ContractErrorCode.INVALID_PAYMENT_TRANCHE })
      assert.throws(() => assertExecuteCombinedPaymentCardRequest({ ...payment, card_id: 'card', selected_order_ids: ['co_a'], no_ocean_limit_waiver_granted: value }),
        { code: ContractErrorCode.INVALID_PAYMENT_TRANCHE })
    }
    assert.equal(assertCreateCombinedPaymentCardRequest({ ...card, items: [{ ...item, allow_customer_deselect: false }] }).items[0].allow_customer_deselect, false)
  })

  it('validates paid_at and projects only installment fields with the expected scalar types', () => {
    const tranche = { custom_order_id: 'co_a', amount_cents: 500, payment_mode: 'installment', payment_provider: 'klarna', idempotency_key: 'pay' }
    const metadata = { bnpl_provider: 'klarna', installment_count: 4, merchant_settled_full_upfront: false, plan_reference: 'plan' }
    const paid_at = '2028-02-29T12:34:56.123+08:00'
    const validated = assertRecordPaymentTrancheRequest({ ...tranche, paid_at, installment_metadata: { ...metadata, extra: { approved: true } } })
    assert.deepEqual(validated.installment_metadata, metadata)
    assert.equal(validated.paid_at, paid_at)
    for (const invalid of ['yesterday', '2027-02-29T12:34:56Z', '2028-02-29', '2028-02-29T12:34:56', null]) {
      assert.throws(() => assertRecordPaymentTrancheRequest({ ...tranche, paid_at: invalid }), { code: ContractErrorCode.INVALID_PAYMENT_TRANCHE })
    }
    for (const invalid of [[], null, { installment_count: 0 }, { installment_count: 1.5 }, { merchant_settled_full_upfront: 'false' }, { plan_reference: {} }, { bnpl_provider: 1 }]) {
      assert.throws(() => assertRecordPaymentTrancheRequest({ ...tranche, installment_metadata: invalid }), { code: ContractErrorCode.INVALID_PAYMENT_TRANCHE })
    }
  })

  it('validates the card customer, expiry and order snapshot', () => {
    const item = { custom_order_id: 'co_a', item_kind: 'active_order_balance', suggested_amount_cents: 500 }
    const request = { customer_email: 'vip@example.com', created_by_staff_id: 'staff', items: [item] }
    for (const expires_at of ['', null, '12/08/2027', '2027-02-29T10:00:00Z', '2027-02-31', 'invalid']) {
      assert.throws(() => assertCreateCombinedPaymentCardRequest({ ...request, expires_at }), { code: ContractErrorCode.COMBINED_CARD_ITEM_INVALID })
    }
    assert.equal(assertCreateCombinedPaymentCardRequest({ ...request, expires_at: '2028-02-29T12:34:56.123+08:00' }).expires_at, '2028-02-29T12:34:56.123+08:00')
    const inferred = assertCreateCombinedPaymentCardRequest(request).items[0].target_type
    assert.equal(inferred, item.item_kind === 'new_draft_deposit' ? 'custom_draft' : 'custom_order')
    for (const target_type of ['standard_draft', 'standard_order', inferred === 'custom_order' ? 'custom_draft' : 'custom_order']) {
      assert.throws(() => assertCreateCombinedPaymentCardRequest({ ...request, items: [{ ...item, target_type }] }),
        { code: ContractErrorCode.COMBINED_CARD_ITEM_INVALID })
    }
    assert.equal(assertCreateCombinedPaymentCardRequest({ ...request, expires_at: '2031-07-02' }).expires_at, '2031-07-02T00:00:00.000Z')
    assert.throws(() => assertCreateCombinedPaymentCardRequest({ ...request, customer_email: 'someone' }), { code: ContractErrorCode.COMBINED_CARD_ITEM_INVALID })
    assert.throws(() => assertCreateCombinedPaymentCardRequest({ ...request, items: [{ ...item, expected_order_status: 'unknown' }] }),
      { code: ContractErrorCode.COMBINED_CARD_ITEM_INVALID })
    assert.throws(() => assertCreateCombinedPaymentCardRequest({ ...request, items: [{ ...item, expected_remaining_balance_cents: -1 }] }),
      { code: ContractErrorCode.INVALID_AMOUNT_CENTS })
  })
})
