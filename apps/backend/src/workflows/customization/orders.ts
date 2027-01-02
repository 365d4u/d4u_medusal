import { customSource } from '../../lib/tracking/authoritative'
import { getProductSpecByProductId } from '../../modules/customization/product-specs'
import { bindCrmCustomer, crmAudit, resolveCrmCustomer } from '../../modules/customization/crm'
import { assertCurrencyCode, normalizeCustomProductPricingInput, assertCreateCustomOrderDraftRequest, assertPhysicalJewelryAnchor, assertRefineCustomOrderSpecsRequest, assertReviewArtifactRequest,
  assertSubmitArtifactRequest, assertCancelCustomOrderRequest, type ReviseCustomQuoteRequest } from '../../shared/contracts'
import { evaluateAutoReleases, evaluateOrderProgress, applyQuoteRevision, computeStageThresholds, calculateCancellationRefund, evaluateStageRelease } from '../../shared/customization-core'
import { anchorColumns, assertMutable, conflict, CustomizationError, expireUnissuedOrderIntents, forbidden, orderForChange, insert, newId, notFound, requireFinance, staff, staffCapabilities, update,
  type Actor, type CustomOrder, type CustomizationRuntime, type Transaction, type Row } from '../../modules/customization/store'
import { domainStatus, progress, progressInput, stripInternalOrderStorage } from '../../modules/customization/queries'
import { recordArtifactDecision } from './fulfillment'
import { domainEvent, stageEvent } from '../../modules/customization/events'

export interface Command {
  actor: Actor; id?: string; artifactId?: string; body: Row; ip?: string; cardToken?: string
  idempotencyKey?: string | string[]; salesChannelIds?: string[]
}
function skuInput(b: Row) {
  if (b.physical_anchor !== undefined) assertPhysicalJewelryAnchor(b.physical_anchor)
  return { sku: b.sku ?? b.physical_anchor?.physical_sku, variant_id: b.variant_id ?? b.physical_anchor?.physical_variant_id,
    product_id: b.product_id ?? b.physical_anchor?.physical_product_id }
}
export async function createCustomDraft(rt: CustomizationRuntime, { actor, body }: Command) {
  const employee = staff(actor)
  const anchor = await rt.acl.resolvePhysicalAnchorSku(skuInput(body))
  const audit = crmAudit(body, employee)
  const customer = await resolveCrmCustomer(rt, rt.reader, audit, { customer_email: body.customer_email, customer_id: body.customer_id })
  return rt.transaction(async tx => {
    await bindCrmCustomer(tx, audit, customer.id)
    const code = body.threshold_policy_code ?? body.threshold_policy?.policy_id
    const rows = await tx.query(`SELECT * FROM d4u_custom_threshold_policy WHERE active AND deleted_at IS NULL AND
      ${code ? 'code=$1' : 'is_default'} ORDER BY code LIMIT 1`, code ? [code] : [])
    const template = rows.rows[0] ?? notFound()
    const policy = { ...template.stages_json, policy_id: template.code, name: template.name, mode: template.mode,
      lock_final_shipment_full_payment: template.lock_final_shipment_full_payment }
    // Suggestions come from the resolved physical product, never the caller's metadata.
    // A range still needs a staff quote. No estimate authorizes a payment or a stage release.
    const spec = await getProductSpecByProductId(tx,anchor.physical_product_id)
    const pricing = spec?.pricing_mode === 'custom_quote' && spec.currency_code === assertCurrencyCode(body.currency_code)
      ? normalizeCustomProductPricingInput(spec) : null
    const single = pricing && pricing.estimated_total_min_cents === pricing.estimated_total_max_cents
      ? pricing.estimated_total_min_cents : null
    const draft = assertCreateCustomOrderDraftRequest({ origin_channel: 'crm_draft', created_by_staff_id: employee.id,
      customer_email: customer.email, customer_id: customer.id, title: body.title ?? 'Custom jewelry',
      currency_code: body.currency_code, estimated_product_total_cents: body.estimated_product_total_cents ?? body.product_total_cents ?? single,
      shipping_fee_cents: body.shipping_fee_cents, physical_anchor: anchor, threshold_policy: policy,
      specs: body.specs ?? body.spec_json, note: body.note, custom_stage_thresholds_cents: body.custom_stage_thresholds_cents })
    const order = await insertCustomDraft(tx, draft, { audit, creator: employee.id,
      bundleGroup: body.bundle_group_no, attribution: body.attribution })
    const clean = stripInternalOrderStorage(order)
    return pricing ? {...clean, custom_pricing:pricing, intended_deposit_cents:pricing.deposit_cents} : clean
  })
}

export async function insertCustomDraft(tx: Transaction, draft: ReturnType<typeof assertCreateCustomOrderDraftRequest>,
  options: { audit: ReturnType<typeof crmAudit>; creator: string
    bundleGroup?: string; attribution?: unknown; reference?: Row }) {
  computeStageThresholds(draft.estimated_product_total_cents, draft.shipping_fee_cents, draft.threshold_policy, draft.custom_stage_thresholds_cents)
  const order = await insert<CustomOrder>(tx, 'order', { ...options.audit, id: newId('co'), order_no: newId('CO'),
    title: draft.title, customer_id: draft.customer_id, customer_email: draft.customer_email,
    ...anchorColumns(draft.physical_anchor), currency_code: draft.currency_code,
    product_total_cents: draft.estimated_product_total_cents, shipping_fee_cents: draft.shipping_fee_cents,
    threshold_policy_code: draft.threshold_policy.policy_id, threshold_policy_snapshot_json: draft.threshold_policy,
    custom_stage_thresholds_json: draft.custom_stage_thresholds_cents ?? null, bundle_group_no: options.bundleGroup ?? null,
    spec_json: { ...draft.specs, note: draft.note, ...options.reference }, staff_id: options.creator })
  tx.afterCommit?.(db=>customSource(db,order,options.attribution))
  return order
}

export async function updateCustomOrderSpec(rt: CustomizationRuntime, { id, actor, body }: Command) {
  const employee = staff(actor)
  const replacement = body.physical_anchor || body.sku || body.product_id || body.variant_id
  const anchor = replacement ? await rt.acl.resolvePhysicalAnchorSku(skuInput(body)) : undefined
  return rt.transaction(async tx => {
    const order = await orderForChange(tx, id!, body.expected_version)
    assertMutable(order)
    await tx.checkOrder?.(order,'advance')
    const spec = assertRefineCustomOrderSpecsRequest({ custom_order_id: order.id, updated_by_staff_id: employee.id,
      specs: body.specs ?? body.spec_json ?? {}, note: body.note,
      physical_anchor: anchor })
    const specs = { ...order.spec_json }
    const patch = { ...spec.specs, ...(spec.note !== undefined && { note: spec.note }) }
    for (const [field, value] of Object.entries(patch)) {
      if (value === null) delete specs[field]
      else specs[field] = value
    }
    return stripInternalOrderStorage(await update<CustomOrder>(tx, 'order', order.id, { spec_json: specs,
      bundle_group_no: body.bundle_group_no === undefined ? order.bundle_group_no : body.bundle_group_no,
      ...(spec.physical_anchor ? anchorColumns(spec.physical_anchor) : {}) }))
  })
}
export async function addCustomArtifact(rt: CustomizationRuntime, { id, actor, body }: Command) {
  const employee = staff(actor)
  return rt.transaction(async tx => {
    const order = await orderForChange(tx, id!, body.expected_version)
    assertMutable(order)
    const rawKind = body.kind
    await tx.checkOrder?.(order,'advance')
    const aliases: Record<string,string> = { cad_3d: 'cad_3d_render', production_photo: 'production_qc_photo', qc_video: 'production_qc_video' }
    const a = assertSubmitArtifactRequest({ custom_order_id: order.id, stage_no: body.stage_no ?? body.stage,
      kind: aliases[rawKind] ?? rawKind, title: body.title ?? rawKind, media_urls: body.media_urls ?? [body.url],
      notes: body.notes, uploaded_by_staff_id: employee.id })
    if (!a.media_urls.every(url => URL.canParse(url) && ['https:', 'http:'].includes(new URL(url).protocol)))
      throw new CustomizationError(422, 'INVALID_ARTIFACT_URL', 'Expected a HTTP(S) media URL')
    const artifactId = newId('art')
    const review = body.review && assertReviewArtifactRequest({ custom_order_id: order.id, artifact_id: artifactId, stage_no: a.stage_no,
      actor_type: 'staff_proxy', acted_by_staff_id: employee.id, decision: body.review.decision,
      evidence_note: body.review.evidence_note, crm_message_ref: body.review.crm_message_ref })
    const reviewedAt = review ? new Date().toISOString() : null
    const artifact = await insert(tx, 'artifact', { id: artifactId, custom_order_id: order.id, stage: a.stage_no, kind: a.kind,
      url: a.media_urls[0], media_urls: a.media_urls, title: a.title, notes: a.notes ?? null, uploaded_by_staff_id: employee.id,
      review_status: review?.decision ?? 'pending_review', review_channel: review ? 'staff_proxy' : null,
      reviewed_by: review ? employee.id : null, reviewed_at: reviewedAt, review_note: review?.evidence_note ?? review?.crm_message_ref ?? null,
      customer_confirmed_at: review?.decision === 'approved' ? reviewedAt : null, review_json: review ? { ...review, reviewed_at: reviewedAt } : null })
    if (review) await recordArtifactDecision(tx, order, { artifact_id: artifactId, stage_no: a.stage_no,
      decision: review.decision, review_channel: 'staff_proxy', reviewed_at: reviewedAt! })
    else await update(tx, 'order', order.id, { current_stage: order.current_stage })
    return artifact
  })
}
export async function reviseCustomQuote(rt: CustomizationRuntime, { id, actor, body }: Command) {
  const employee = staff(actor)
  return rt.transaction(async tx => {
    const o = await orderForChange(tx, id!, body.expected_version)
    if (o.status==='draft' && body.customer_acknowledged!==true) conflict('Draft quotes require customer confirmation')
    await tx.checkOrder?.(o,'propose_quote')
    const { rows } = await tx.query(`SELECT coalesce(max(revision_no),0) AS revision,
      bool_or(NOT customer_agreed AND deleted_at IS NULL AND snapshot_json->>'voided_at' IS NULL) AS pending
      FROM d4u_custom_quote_revision WHERE custom_order_id=$1`, [o.id])
    if (rows[0].pending) conflict('Decide the current proposal first')
    const result = applyQuoteRevision({ ...await progressInput(tx, o), shipping_fee_cents: o.shipping_fee_cents,
      status: domainStatus(o), current_revision_no: rows[0].revision }, { ...body, revision_reason: body.revision_reason ?? body.reason,
      custom_order_id: o.id, revised_by_staff_id: employee.id } as ReviseCustomQuoteRequest, { revision_id: newId('rev') })
    const r = result.revision
    await tx.checkOrder?.(o,'quote_total',r.new_product_total_cents+r.new_shipping_fee_cents)
    await insert(tx, 'quote_revision', { id: r.revision_id, custom_order_id: o.id, revision_no: r.revision_no,
      prev_product_total_cents: o.product_total_cents, new_product_total_cents: r.new_product_total_cents,
      prev_shipping_fee_cents: o.shipping_fee_cents, new_shipping_fee_cents: r.new_shipping_fee_cents,
      delta_cents: result.delta_grand_total_cents, reason: r.revision_reason, customer_agreed: r.customer_acknowledged,
      agreed_at: r.customer_acknowledged ? r.revised_at : null, actor_staff_id: employee.id,
      snapshot_json: { ...r, original_overrides: o.custom_stage_thresholds_json } })
    if (r.customer_acknowledged) await applyConfirmedQuote(tx,o,r)
    else await update(tx,'order',o.id,{current_stage:o.current_stage})
    const p = r.customer_acknowledged ? result.updated_progress : result.previous_progress
    await tx.eventSink.append(tx, [domainEvent(o, 'custom_order.quote_revised', 'quote:' + r.revision_id, {
      ...r, total_paid_cents: p.total_paid_cents, remaining_balance_cents: p.remaining_balance_cents, current_unlocked_stage: p.current_unlocked_stage })])
    return result
  })
}

async function applyConfirmedQuote(tx: Transaction,o: CustomOrder,r: Row) {
  const current = await update<CustomOrder>(tx,'order',o.id,{product_total_cents:r.new_product_total_cents,
    shipping_fee_cents:r.new_shipping_fee_cents,custom_stage_thresholds_json:r.new_custom_stage_thresholds_cents})
  const state = await progressInput(tx,current)
  const p = evaluateAutoReleases(state)
  if (o.status==='active' && p.current_unlocked_stage>state.current_unlocked_stage) {
    await update(tx,'order',o.id,{stage_started:true,current_stage:p.current_unlocked_stage})
    await tx.eventSink.append(tx,p.stages.slice(state.current_unlocked_stage,p.current_unlocked_stage).map(stage =>
      stageEvent(current,stage,p.total_paid_cents,{release_mode:'auto_threshold_met'})))
  }
  if (p.is_fully_paid && p.total_paid_cents < r.previous_grand_total_cents)
    await tx.eventSink.append(tx,[domainEvent(o,'custom_order.fully_paid','fully-paid:'+o.id,{
      grand_total_cents:p.grand_total_cents,total_paid_cents:p.total_paid_cents,currency_code:o.currency_code })])
}

export async function decideQuote(tx: Transaction,o: CustomOrder,actor: Actor,
  decision: Extract<import('../../shared/contracts').OrderCommand,{action:'confirm_quote'|'void_quote'}>) {
  assertMutable(o)
  if (actor.type==='card' || (actor.type==='customer' && (actor.id!==o.customer_id || decision.action!=='confirm_quote'))) forbidden()
  if (decision.action==='confirm_quote' && actor.type==='staff' && !decision.evidence) conflict('Confirmation evidence is required')
  const {rows:[q]}=await tx.query(`SELECT * FROM d4u_custom_quote_revision WHERE custom_order_id=$1 AND revision_no=$2
    AND deleted_at IS NULL AND NOT customer_agreed AND agreed_at IS NULL AND snapshot_json->>'voided_at' IS NULL FOR UPDATE`,
    [o.id,decision.revision])
  if (!q || q.prev_product_total_cents!==o.product_total_cents || q.prev_shipping_fee_cents!==o.shipping_fee_cents)
    conflict('Quote is no longer current')
  const at=new Date().toISOString()
  const audit={decided_by:actor.id,decided_as:actor.type,decided_at:at}
  if (decision.action==='void_quote') {
    await update(tx,'quote_revision',q.id,{snapshot_json:{...q.snapshot_json,...audit,voided_at:at,void_reason:decision.reason}})
    await update(tx,'order',o.id,{product_total_cents:o.product_total_cents,shipping_fee_cents:o.shipping_fee_cents,
      custom_stage_thresholds_json:o.custom_stage_thresholds_json})
  } else {
    await tx.checkOrder?.(o,'quote_total',q.new_product_total_cents+q.new_shipping_fee_cents)
    const r={...q.snapshot_json,...audit,customer_acknowledged:true,confirmation_evidence:decision.evidence}
    if (r.new_product_total_cents!==q.new_product_total_cents || r.new_shipping_fee_cents!==q.new_shipping_fee_cents)
      conflict('Quote snapshot requires review')
    await update(tx,'quote_revision',q.id,{customer_agreed:true,agreed_at:at,snapshot_json:r})
    await applyConfirmedQuote(tx,o,r)
  }
  return q.id as string
}

export async function advanceCustomStage(rt: CustomizationRuntime, { id, actor, body }: Command) {
  const employee = staff(actor)
  return rt.transaction(async tx => {
    const o = await orderForChange(tx, id!, body.expected_version)
    if (o.status !== 'active') conflict('Only an active order may advance')
    await tx.checkOrder?.(o,'advance')
    const target = body.target_stage_no ?? body.target_stage
    const requested = body.override ?? (body.override_reason || body.approval_ref ? body : undefined)
    if (requested && !staffCapabilities(employee).can_override_stage_1_to_3) forbidden()
    const state=await progressInput(tx,o)
    const p=evaluateOrderProgress(state)
    const decision = evaluateStageRelease({ progress: p, target_stage_no: target,
      actor: { is_superadmin: employee.is_superadmin, can_override_stage_4: staffCapabilities(employee).can_override_stage_4 }, override_id: newId('ovr'),
      override: requested && { custom_order_id: o.id, target_stage_no: target, approved_by_staff_id: employee.id,
        override_reason: requested.override_reason ?? requested.reason,
        request_final_shipment_override: target === 4, superadmin_approval_ref: requested.approval_ref ?? requested.superadmin_approval_ref } })
    if (!decision.allowed) throw new CustomizationError(decision.http_status, decision.code, decision.message)
    // An approval already recorded for these exact terms remains auditable
    // even though shipping is independently blocked by a shortfall.
    if (decision.audit && target===4 && p.current_unlocked_stage===4 &&
        state.stage_overrides?.some(({final_approval:a})=>a?.custom_order_id===o.id &&
          a.threshold_cents_at_override===p.grand_total_cents && a.total_paid_cents_at_override===p.total_paid_cents &&
          a.shortfall_cents_at_override===p.remaining_balance_cents)) {
      const existing=evaluateStageRelease({progress:p,target_stage_no:4,actor:{is_superadmin:employee.is_superadmin}})
      if (!existing.allowed) conflict('Stage approval changed')
      return existing
    }
    if (decision.audit) await insert(tx, 'stage_override', { id: decision.audit.override_id, custom_order_id: o.id,
      target_stage: target, override_type: decision.release_mode, reason: decision.audit.override_reason,
      approval_ref: decision.audit.superadmin_approval_ref ?? requested.approval_ref ?? requested.superadmin_approval_ref ?? null, actor_staff_id: employee.id,
      actor_role: employee.role, snapshot_json: decision.audit })
    if (decision.release_mode !== 'already_unlocked') {
      await update(tx, 'order', o.id, { current_stage: target, stage_started: true })
      if (!p.stages[target - 1].is_already_unlocked) await tx.eventSink.append(tx, [stageEvent(o, p.stages[target - 1], p.total_paid_cents, { release_mode: decision.release_mode,
        ...(decision.audit ? { override_id: decision.audit.override_id, approved_by_staff_id: employee.id, override_reason: decision.audit.override_reason } : {}) })])
    }
    return decision
  })
}
export async function cancelCustomOrder(rt: CustomizationRuntime, { id, actor, body }: Command) {
  const employee = staff(actor)
  const result = await rt.transaction(async tx => {
    const o = await orderForChange(tx, id!)
    const readyToShip = o.stage_started && o.current_stage >= 4
    if (readyToShip || body.approved_refund_cents !== undefined) requireFinance(employee)
    const cancellation = assertCancelCustomOrderRequest({ actor_id: employee.id, cancelled_by_actor: 'staff', custom_order_id: o.id,
      cancellation_reason: body.cancellation_reason ?? body.reason, approved_refund_cents: body.approved_refund_cents,
      refund_approved_by_staff_id: employee.id, refund_decision_note: body.refund_decision_note })
    // A previous native cancellation may need retrying after the ledger committed the requested version.
    if (o.status === 'cancelled' && o.medusa_order_id) return o
    assertMutable(o)
    await tx.checkOrder?.(o,'cancel')
    if (body.expected_version !== undefined && o.version !== body.expected_version) conflict('Order version changed')
    const p = await progress(tx, o)
    const refund = calculateCancellationRefund({ ...cancellation, highest_started_stage_no: p.current_unlocked_stage,
      thresholds: p.thresholds, total_paid_cents: p.total_paid_cents })
    const reserved = await tx.query("SELECT coalesce(sum(amount_cents),0) AS n FROM d4u_custom_refund WHERE custom_order_id=$1 AND status='pending'", [o.id])
    if (Number(reserved.rows[0].n) > refund.approved_refund_cents) conflict('Pending refunds exceed the cancellation approval')
    if (readyToShip) await insert(tx, 'stage_override', { id: newId('ovr'), custom_order_id: o.id,
      target_stage: null, override_type: 'ready_to_ship_cancellation', reason: cancellation.cancellation_reason,
      approval_ref: body.approval_ref ?? null, actor_staff_id: employee.id, actor_role: employee.role, snapshot_json: refund })
    if (refund.is_finance_override) await insert(tx, 'stage_override', { id: newId('ovr'), custom_order_id: o.id,
      target_stage: null, override_type: 'finance_refund', reason: refund.refund_decision_note,
      approval_ref: body.approval_ref ?? null, actor_staff_id: employee.id, actor_role: employee.role, snapshot_json: refund })
    const cancelled = await update(tx, 'order', o.id, { status: 'cancelled', cancelled_at: new Date().toISOString(),
      cancellation_summary_json: { ...refund, refunded_at_cancellation_cents: o.refunded_total_cents, reason: cancellation.cancellation_reason, cancelled_by: employee.id } })
    await expireUnissuedOrderIntents(tx, o.id)
    await tx.eventSink.append(tx, [domainEvent(o, 'custom_order.cancelled', 'cancel:' + o.id, {
      ...refund, cancelled_by_actor: 'staff', actor_id: employee.id, cancellation_reason: cancellation.cancellation_reason })])
    return cancelled
  })
  if (result.medusa_order_id) await rt.acl.cancelMedusaOrder(result.medusa_order_id)
  return stripInternalOrderStorage(result)
}
