import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import {
  ContractErrorCode,
  ContractValidationError,
  DEFAULT_GENERIC_CUSTOM_JEWELRY_SKU,
  POLICY_A_CUMULATIVE,
  POLICY_B_DEFAULT,
  assertApproveStageOverrideRequest,
  assertCancelCustomOrderRequest,
  assertCreateCombinedPaymentCardRequest,
  assertCreateCustomOrderDraftRequest,
  assertCustomOrderDomainWebhookEvent,
  assertExecuteCombinedPaymentCardRequest,
  assertMixedCheckoutPreviewRequest,
  assertOrderPaidQueueEventV11,
  assertPhysicalJewelryAnchor,
  assertRecordPaymentTrancheRequest,
  assertReviewArtifactRequest,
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

  it('validates transitions, overrides, revisions, artifacts, cancellations, combined cards, mixed checkout', () => {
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
    assertMixedCheckoutPreviewRequest({
      items: [
        {
          line_id: 'line_std_1',
          kind: 'standard',
          title: 'Silver Chain',
          quantity: 1,
          unit_price_cents: 22_000,
          physical_anchor: {
            physical_product_id: 'prod_std_1',
            physical_variant_id: 'var_std_1',
            physical_sku: 'STD-CHAIN-01',
            requires_shipping: true,
            product_classification: 'physical_standard_jewelry',
            is_billable_digital_good: false,
          },
        },
      ],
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
      paid_ratio_bps: 2606,
      is_fully_paid: false,
    })
    assert.equal(v11.event_schema_version, '1.1')
    assert.equal(v11.order_kind, 'custom_tranche')
    assert.equal(v11.paid_ratio_bps, 2606)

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
    assert.equal(webhook.event_type, 'custom_order.stage_unlocked')
  })
})
