import { mobileScope } from './woo-mobile-fixture'
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { PGlite } from '@electric-sql/pglite'
import { WooMobileOrders } from '../src/compat/woo-mobile/orders'

test('discard removes only an owned, unsubmitted mobile draft and serializes with invoice submission', async () => {
  const db = new PGlite()
  try {
    await db.exec(`CREATE TABLE d4u_content_record (
      id text PRIMARY KEY, key text UNIQUE, payload jsonb, created_at timestamptz,
      updated_at timestamptz, deleted_at timestamptz
    )`)
    const queues = new Map<string, Promise<void>>()
    const lock = {
      execute(key: string, task: () => Promise<unknown>) {
        const next = (queues.get(key) ?? Promise.resolve()).then(task)
        queues.set(key, next.then(() => {}, () => {}))
        return next
      },
    }
    let startIssue!: () => void
    let finishIssue!: () => void
    let issued = 0
    const issuing = new Promise<void>(resolve => { startIssue = resolve })
    const ready = new Promise<void>(resolve => { finishIssue = resolve })
    const service = new WooMobileOrders(mobileScope(lock), db, async () => {
      startIssue()
      await ready
      issued++
      return { display_id: 207001 }
    }, async (number) => ({ partial: false, order: { id: Number(number) } }))
    const input = { status: 'auto-draft', fee_lines: [{ name: 'Fixture fee', total: '12.50' }] }
    const first = await service.create('employee-a', input, 'first-form')
    const id = String(first.id)
    await assert.rejects(service.discard('employee-b', id), { status: 404 })
    assert.equal((await service.getDraft('employee-a', id))?.id, first.id)
    assert.equal((await service.discard('employee-a', id)).id, first.id)
    assert.equal(await service.getDraft('employee-a', id), null)
    await assert.rejects(service.discard('employee-a', id), { status: 404 })
    await assert.rejects(service.update('employee-a', id, { status: 'pending' }), { status: 404 })
    await assert.rejects(service.create('employee-a', input, 'first-form'), { status: 404 })
    assert.equal(issued, 0)

    const second = await service.create('employee-a', input, 'second-form')
    const secondId = String(second.id)
    const submission = service.update('employee-a', secondId, { status: 'pending' })
    await issuing
    const rejectedDiscard = assert.rejects(service.discard('employee-a', secondId), { status: 409 })
    finishIssue()
    const invoice = await submission
    await rejectedDiscard
    assert.equal(issued, 1)
    await assert.rejects(service.discard('employee-a', String(invoice.id)), { status: 404 })
    await assert.rejects(service.discard('employee-a', secondId), { status: 409 })
    assert.equal((await service.getDraft('employee-a', secondId))?.id, invoice.id)
  } finally {
    await db.close()
  }
})
