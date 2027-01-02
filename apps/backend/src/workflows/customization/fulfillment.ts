import { assertCustomWritable } from '../../modules/customization/store'
import { recordShippingOverride, shippingGuard } from '../../modules/customization/shipping-guard'
import { ContractValidationError, assertArtifactReviewBody, assertCompleteCustomOrderRequest, assertReviewArtifactRequest, assertShipCustomOrderRequest, type CustomOrderArtifactReviewEvent } from '../../shared/contracts'
import { evaluateAutoReleases, shipmentStageBlock } from '../../shared/customization-core'
import { domainEvent, stageEvent } from '../../modules/customization/events'
import { orderDetail, progress, progressInput, stripInternalOrderStorage } from '../../modules/customization/queries'
import { newId, assertOrderVersion, CustomizationError, expireUnissuedOrderIntents, forbidden, notFound, orderForChange, staff, update,
  type CustomizationRuntime, type CustomOrder, type Transaction } from '../../modules/customization/store'
import type { Command } from './orders'

async function auditTime(tx: Transaction) {
  const { rows } = await tx.query('SELECT clock_timestamp() AS recorded_at')
  return new Date(rows[0].recorded_at).toISOString()
}

export async function shipCustomOrder(rt: CustomizationRuntime, { actor, id, body }: Command) {
  const employee = staff(actor)
  const { expected_version, ...shipment } = assertShipCustomOrderRequest(body)
  return rt.transaction(async tx => {
    const order = await orderForChange(tx, id!)
    const reason = shipmentStageBlock(order.status, order.stage_started ? order.current_stage : 0)
    const override = !reason || reason === 'ORDER_NOT_READY_TO_SHIP'
      ? await shippingGuard(tx,'custom_order',order.id,body,employee.id,'ship',newId('ship')) : undefined
    if (reason) {
      const messages = { ORDER_ALREADY_SHIPPED: 'Order has already shipped', ORDER_ALREADY_COMPLETED: 'Order has already completed',
        ORDER_CANCELLED: 'Order was cancelled', ORDER_NOT_READY_TO_SHIP: 'Final shipment has not been released' }
      throw new CustomizationError(409, reason, messages[reason])
    }
    const eligibility = await progress(tx, order)
    if (eligibility.remaining_balance_cents>0)
      throw new ContractValidationError('FINAL_PAYMENT_REQUIRED_BEFORE_SHIP','Final shipment requires full payment',
        {shortfall_cents:eligibility.remaining_balance_cents})
    if (eligibility.ship_blocked_reason) {
      const shortfall_cents = eligibility.remaining_balance_cents
      throw new ContractValidationError(eligibility.ship_blocked_reason, `Final shipment requires another ${shortfall_cents} cents`, { shortfall_cents })
    }
    assertOrderVersion(order, expected_version)
    if (!tx.checkOrder) throw new CustomizationError(409,'ORDER_NOT_READY_TO_SHIP','Address verification unavailable')
    await tx.checkOrder(order,'ship')
    await tx.query(`INSERT INTO d4u_order_task(order_id,kind,reference,cause) VALUES ($1,'ship','unit',$2)`,
      [order.medusa_order_id ?? order.id,order.id+':'+order.version])
    await recordShippingOverride(tx,override)
    const shipped_at = await auditTime(tx)
    const result = await update<CustomOrder>(tx, 'order', order.id, { ...shipment, shipped_at, shipped_by: employee.id, status: 'shipped' })
    await expireUnissuedOrderIntents(tx, order.id)
    await tx.eventSink.append(tx, [domainEvent(order, 'custom_order.shipped', 'shipped:' + order.id, {
      order_id: order.id, order_no: order.order_no, shipping_carrier: shipment.shipping_carrier,
      tracking_number: shipment.tracking_number, tracking_url: shipment.tracking_url ?? null, shipped_at,
    })])
    return { order: stripInternalOrderStorage(result) }
  })
}

export async function completeCustomOrder(rt: CustomizationRuntime, { actor, id, body }: Command) {
  const employee = staff(actor)
  const { expected_version, ...completion } = assertCompleteCustomOrderRequest(body)
  return rt.transaction(async tx => {
    const order = await orderForChange(tx, id!)
    if (order.status === 'completed') throw new CustomizationError(409, 'ORDER_ALREADY_COMPLETED', 'Order has already completed')
    if (order.status === 'cancelled') throw new CustomizationError(409, 'ORDER_CANCELLED', 'Order was cancelled')
    if (order.status !== 'shipped') throw new CustomizationError(409, 'ORDER_NOT_SHIPPED', 'Ship the order before completion')
    await tx.checkOrder?.(order,'complete')
    assertOrderVersion(order, expected_version)
    const completed_at = await auditTime(tx)
    const result = await update<CustomOrder>(tx, 'order', order.id, { ...completion, completed_at, completed_by: employee.id, status: 'completed' })
    await expireUnissuedOrderIntents(tx, order.id)
    await tx.eventSink.append(tx, [domainEvent(order, 'custom_order.completed', 'completed:' + order.id, {
      order_id: order.id, order_no: order.order_no, completed_at,
    })])
    return { order: stripInternalOrderStorage(result) }
  })
}

export async function reviewCustomArtifact(rt: CustomizationRuntime, { actor, id, artifactId, body }: Command) {
  if (actor.type === 'card') forbidden()
  const employee = actor.type === 'staff' ? staff(actor) : null
  const channel = employee ? 'staff_proxy' : 'customer_self'
  return rt.transaction(async tx => {
    if (!employee && !id?.startsWith('co_')) notFound()
    if (!employee) {
      if (!(await tx.query('SELECT 1 FROM d4u_custom_order WHERE id=$1 AND customer_id=$2 AND deleted_at IS NULL',[id,actor.id])).rows.length) notFound()
      await assertCustomWritable(tx,null,[id!])
    }
    const order = employee ? await orderForChange(tx, id!) : (await tx.query<CustomOrder>(`SELECT * FROM d4u_custom_order
      WHERE id=$1 AND customer_id=$2 AND deleted_at IS NULL FOR UPDATE`, [id, actor.id])).rows[0] ?? notFound()
    const artifact = (await tx.query(`SELECT * FROM d4u_custom_artifact
      WHERE custom_order_id=$1 AND id=$2 AND deleted_at IS NULL FOR UPDATE`, [order.id, artifactId])).rows[0] ?? notFound()
    if (order.status !== 'active') throw new CustomizationError(409, 'ORDER_NOT_REVIEWABLE', 'Only active orders accept reviews')
    await tx.checkOrder?.(order,'review_artifact')
    if (artifact.review_status !== 'pending_review')
      throw new CustomizationError(409, 'ARTIFACT_ALREADY_REVIEWED', 'This artifact already has a decision')
    const { decision, review_note } = assertArtifactReviewBody(body, channel)
    const review = assertReviewArtifactRequest({ custom_order_id: order.id, artifact_id: artifact.id, stage_no: artifact.stage, decision,
      ...(employee ? { actor_type: 'staff_proxy', acted_by_staff_id: employee.id, evidence_note: review_note } :
        { actor_type: 'customer', customer_id: actor.id, comment: review_note }) })
    const reviewed_at = await auditTime(tx)
    await update(tx, 'artifact', artifact.id, { review_status: decision, review_channel: channel, reviewed_by: actor.id,
      reviewed_at, review_note: review_note ?? null, review_json: { ...review, reviewed_at },
      customer_confirmed_at: decision === 'approved' ? reviewed_at : null })
    await recordArtifactDecision(tx, order, {
      artifact_id: artifact.id, stage_no: artifact.stage, decision, review_channel: channel, reviewed_at,
    })
    const detail = await orderDetail(tx, order.id, actor)
    return { ...detail, artifact: detail.artifacts.find(row => row.id === artifact.id)! }
  })
}

// Upload-time proxy reviews and subsequent reviews share the same gate evaluation and event.
export async function recordArtifactDecision(tx: Transaction, order: CustomOrder, review: CustomOrderArtifactReviewEvent['payload']) {
  const events = [domainEvent(order, 'custom_order.artifact_reviewed', 'review:' + review.artifact_id, review)]
  if (order.status === 'active') {
    const state = await progressInput(tx, order)
    const progress = evaluateAutoReleases(state)
    await update(tx, 'order', order.id, { current_stage: progress.current_unlocked_stage || 1, stage_started: progress.current_unlocked_stage > 0 })
    for (const stage of progress.stages.slice(state.current_unlocked_stage, progress.current_unlocked_stage)) {
      events.push(stageEvent(order, stage, progress.total_paid_cents, { release_mode: 'auto_threshold_met' }))
    }
  } else {
    // An existing upload-time review on a draft remains evidence for its first payment.
    await update(tx, 'order', order.id, { current_stage: order.current_stage })
  }
  await tx.eventSink.append(tx, events)
}
