import { randomUUID } from 'node:crypto'
import { sign } from 'jsonwebtoken'
import { medusaIntegrationTestRunner } from '@medusajs/test-utils'
import { asValue } from '@medusajs/framework/awilix'
import { Modules, ProductStatus } from '@medusajs/framework/utils'
import { createProductsWorkflow, linkSalesChannelsToApiKeyWorkflow } from '@medusajs/medusa/core-flows'
import { customizationRuntime } from '../../src/adapters/medusa-customization-acl'
import { dispatchPendingCustomOutboxEvents } from '../../src/modules/customization/outbox'
import { medusaAccount } from '../../src/adapters/medusa-account'
import { newSession, revokeCustomer } from '../../src/modules/customer-account/sessions'
import { database } from '../../src/modules/payment-shared/security'
import { DEFAULT_GENERIC_CUSTOM_JEWELRY_SKU, type SelfServeDepositResponse } from '../../src/shared/contracts'
import { protocolFixture } from '../../tests/custom-gateway-fixture'

jest.setTimeout(60000)
const env: Record<string,string> = { BUSINESS_ENVIRONMENT: 'test', STAFF_ACCESS_ENABLED: 'true',
  FEISHU_DEFAULT_ROLE: 'manual', PAID_NOTIFICATIONS_ENABLED: 'false', ANALYTICS_ZERNIO_ENABLED: 'false' }

function expectPrivate(response: { headers: Record<string, unknown> }) {
  expect(response.headers['cache-control']).toBe('no-store')
  expect(response.headers['referrer-policy']).toBe('no-referrer')
}

medusaIntegrationTestRunner({
  env,
  testSuite: ({ api, getContainer, dbConfig }) => {
    env.DATABASE_URL = dbConfig.clientUrl
    afterEach(async () => { await database(dbConfig.clientUrl).end() })

    it('authenticates a concurrent deposit checkout and settles exactly one physical Medusa order through the public card', async () => {
      const scope = getContainer()
      const db = database(dbConfig.clientUrl)
      // The order projection also reads the invoice audit sink installed by operations.
      await db.query(`CREATE TABLE IF NOT EXISTS d4u_invoice_audit(id bigserial PRIMARY KEY, invoice_number text, actor_name_snapshot text,
        provenance text, actor text, source text, operation text, before_value jsonb, after_value jsonb, occurred_at timestamptz DEFAULT now())`)
      // Local provider transport only. Keep the real account, SKU, order and outbox adapters.
      const provider = protocolFixture()
      scope.register('customPaymentGateway', asValue(provider.gateway))
      const key = await scope.resolve(Modules.API_KEY).createApiKeys({ title: 'Deposit', type: 'publishable', created_by: 'test' })
      const channels = scope.resolve(Modules.SALES_CHANNEL)
      const [channel, privateChannel, disabled] = await channels.createSalesChannels([
        { name: 'Jewelry' }, { name: 'Private' }, { name: 'Disabled' },
      ])
      await linkSalesChannelsToApiKeyWorkflow(scope).run({ input: { id: key.id, add: [channel.id, disabled.id] } })
      const profile = await scope.resolve(Modules.FULFILLMENT).createShippingProfiles({ name: 'Jewelry', type: 'default' })
      const ring = (name: string, id?: string, status = ProductStatus.PUBLISHED) => ({
        title: 'Custom ring ' + name, status, thumbnail: 'https://example.test/ring.jpg',
        shipping_profile_id: profile.id, sales_channels: id ? [{ id }] : [],
        options: [{ title: 'Size', values: ['7','8'] }],
        variants: ['7','8'].map(size => ({ title: size, sku: name+'-'+size, options: { Size: size }, manage_inventory: false, prices: [] })),
      })
      const { result: [design, hidden, ...unavailable] } = await createProductsWorkflow(scope).run({ input: {
        products: [ring('published', channel.id), ring('draft', channel.id, ProductStatus.DRAFT),
          ring('private', privateChannel.id), ring('disabled', disabled.id), ring('unassigned')],
      } })
      await channels.updateSalesChannels(disabled.id, { is_disabled: true })
      const customer = await scope.resolve(Modules.CUSTOMER).createCustomers({ email: 'buyer@example.test',first_name:'Dee',last_name:'Lee',phone:'+12125550123',has_account: true })
      const session = await newSession(db, medusaAccount(scope), customer.id)
      const user = await scope.resolve(Modules.USER).createUsers({ email: 'staff@example.test' })
      await db.query(`INSERT INTO d4u_content_record(id,key,payload,created_at,updated_at)
        VALUES ($1,$2,$3,now(),now())`, [randomUUID(), 'staff:' + user.id, { enabled: true, super_admin: true, pages: [] }])
      const staff = sign({ actor_id: user.id, actor_type: 'user', auth_identity_id: randomUUID() },
        scope.resolve('configModule').projectConfig.http.jwtSecret!)
      const admin = { headers: { authorization: 'Bearer ' + staff } }
      const store = { headers: { 'x-publishable-api-key': key.token }, validateStatus: () => true }
      const member = { ...store, headers: { ...store.headers, authorization: 'Bearer ' + session.access_token } }
      const url = '/store/custom-orders/self-serve-deposit'
      const specUrl = '/admin/custom-orders/product-specs/' + design.id
      const quote = { pricing_mode: 'custom_quote', deposit_cents: 12500, estimated_total_min_cents: 96000,
        estimated_total_max_cents: 150000, currency_code: 'usd' }
      const put = async (fields: object) => (await api.put(specUrl, fields, admin)).data.spec
      const brief = { product_id: design.id, notes: '  Round\nstone\u0000 ', preferred_contact: 'Email', metal_preference: 'Gold', size_note: '7' }
      const keyValue = randomUUID()
      const start = (fields = {}) => api.post(url, { ...brief, ...fields }, {
        ...member, headers: { ...member.headers, 'Idempotency-Key': keyValue },
      })
      const anonymous = await api.post(url, brief, store)
      expect(anonymous.status).toBe(401)
      expectPrivate(anonymous)
      for (const product_id of [hidden.id, 'prod_missing']) expect((await start({ product_id })).status).toBe(404)
      expect(unavailable).toHaveLength(3)
      for (const product of unavailable) {
        expect(product.status).toBe(ProductStatus.PUBLISHED)
        const configured = await api.put('/admin/custom-orders/product-specs/' + product.id, quote, admin)
        expect(configured.data.spec.self_serve_deposit_enabled).toBe(true)
        const response = await start({ product_id: product.id })
        expect([response.status, response.data.code]).toEqual([404, 'NOT_FOUND'])
      }
      for (const field of ['amount_cents','price','deposit_cents','currency_code','customer_id','email'])
        expect((await start({ [field]: 'forged' })).status).toBe(400)
      expect((await start({ notes: '<script>bad()</script>' })).status).toBe(400)
      expect((await api.post(url, brief, member)).status).toBe(400)
      const denied = async (code: string) => {
        const response = await start()
        expect([response.status, response.data.code]).toEqual([409, code])
      }
      await denied('NOT_CUSTOM_QUOTE_PRODUCT')
      expect((await put(quote)).self_serve_deposit_enabled).toBe(true)
      expect((await put({ ...quote, pricing_mode: 'standard', self_serve_deposit_enabled: true })).self_serve_deposit_enabled).toBe(false)
      await denied('NOT_CUSTOM_QUOTE_PRODUCT')
      for (const deposit_cents of [0, -1, null]) {
        expect((await put({ ...quote, deposit_cents, self_serve_deposit_enabled: true })).self_serve_deposit_enabled).toBe(false)
        await denied('DEPOSIT_NOT_CONFIGURED')
      }
      expect((await put({ ...quote, self_serve_deposit_enabled: false })).self_serve_deposit_enabled).toBe(false)
      await denied('SELF_SERVE_DEPOSIT_DISABLED')
      const batch = await api.get('/admin/custom-orders/product-specs?product_ids=' + design.id, admin)
      expect(batch.data.specs[design.id].self_serve_deposit_enabled).toBe(false)
      expect((await api.get('/store/products/' + design.id, store)).data.product.custom_pricing.self_serve_deposit_enabled).toBe(false)
      expect((await put(quote)).self_serve_deposit_enabled).toBe(true)
      const spec = (await api.get(specUrl, admin)).data
      expect(spec.spec.self_serve_deposit_enabled).toBe(true)
      expect(spec.resolved_pricing.self_serve_deposit_enabled).toBe(true)
      const detail = (await api.get('/store/products/' + design.id, store)).data.product
      const listing = (await api.get('/store/products?id=' + design.id, store)).data.products
      for (const product of [detail, listing[0]]) {
        expect(product.custom_pricing).toMatchObject({ ...quote, self_serve_deposit_enabled: true })
        expect(product.custom_pricing.updated_by).toBeUndefined()
      }

      const pair = await Promise.all([start(), start()])
      expect(pair.map(r => r.status)).toEqual([201,201])
      pair.forEach(expectPrivate)
      expect(pair.map(r => r.data.reused).sort()).toEqual([false,true])
      const result: SelfServeDepositResponse = pair.find(r => !r.data.reused).data
      expect(result).toEqual({
        draft_id: expect.any(String), draft_number: expect.any(String), card_id: expect.any(String),
        card_token: expect.stringMatching(/^[\w-]{43}$/), card_no: expect.any(String), pay_path: '/pay/' + result.card_token,
        product_id: design.id, product_title: design.title, deposit_cents: 12500, estimated_total_cents: 96000,
        currency_code: 'usd', expires_at: expect.any(String), reused: false,
      })
      expect(Date.parse(result.expires_at)).toBeGreaterThan(Date.now())
      const replay = { ...result, reused: true }
      expect(pair.find(r => r.data.reused).data).toEqual(replay)
      expect((await api.post(url, { ...brief, idempotency_key: keyValue }, member)).data).toEqual(replay)
      const changed = await start({ notes: 'Square stone' })
      expect([changed.status, changed.data.code]).toEqual([409, 'PAYMENT_CONFLICT'])
      const orders = async () => (await db.query('SELECT * FROM d4u_custom_order WHERE customer_id=$1', [customer.id])).rows
      expect(await orders()).toEqual([expect.objectContaining({
        id: result.draft_id, order_no: result.draft_number, status: 'draft', medusa_order_id: null, paid_total_cents: 0,
        sku: DEFAULT_GENERIC_CUSTOM_JEWELRY_SKU, requires_shipping: true, is_billable_digital_good: false,
        source: 'storefront_self_serve', customer_email: customer.email, product_total_cents: 96000, shipping_fee_cents: 0,
        spec_json: expect.objectContaining({ reference_product_id: design.id, product_title: design.title, product_handle: design.handle,
          thumbnail: design.thumbnail, source: 'storefront_self_serve', notes: 'Round stone', metal_preference: 'Gold',
          size_note: '7', preferred_contact: 'Email' }),
      })])
      const cards = (await db.query('SELECT * FROM d4u_custom_payment_card WHERE customer_id=$1', [customer.id])).rows
      expect(cards).toHaveLength(1)
      expect(cards[0]).toMatchObject({ id: result.card_id, status: 'open', idempotency_key: null,
        items_json: [{ custom_order_id: result.draft_id, item_kind: 'new_draft_deposit', suggested_amount_cents: 12500,
          allow_customer_deselect: false, allow_amount_edit: false }] })
      const payment = { payment_provider: 'paypal_ppcp', idempotency_key: randomUUID() }
      for (const endpoint of ['payments','payment-intents']) {
        const direct = await api.post('/store/custom-orders/' + result.draft_id + '/' + endpoint, { ...payment, amount_cents: 1 }, member)
        expect(direct.status).toBe(409)
      }
      const card = '/store/payment-cards/' + result.card_token
      expect((await api.get(card, store)).data).toMatchObject({ status: 'open', total_amount_cents: 12500 })
      const delivery = {first_name:'Recipient',last_name:'C',address_1:'3 Shipping Road',city:'Seattle',
        province:'WA',country_code:'us',postal_code:'98101',phone:'2065550123'}
      const contact = {contact_version:1,email:'proxy@example.test',same_address:false,shipping_address:delivery,
        billing_address:{...delivery,first_name:'Payer',address_1:'2 Billing Road'}}
      const intent = await api.post(card + '/payment-intents', {...payment,...contact}, store)
      expect(intent.status).toBe(201)
      expect((await orders())[0].medusa_order_id).toBeNull()
      expect(intent.data.amount_cents).toBe(12500)
      provider.paypalNotice(intent.data.session.order_id)
      const capture = () => api.post(card + '/payment-intents/' + intent.data.id + '/capture', {}, store)
      const settled = await capture()
      expect(settled.data).toMatchObject({ status: 'settled', receipt: { amount_cents: 12500 } })
      expect((await capture()).data).toEqual(settled.data)
      await put({ ...quote, self_serve_deposit_enabled: false })
      const receipt = await start({ notes: 'Round stone' })
      expect(receipt.status).toBe(201)
      expect(receipt.data).toEqual(replay)
      const changedReceipt = await start({ size_note: '8' })
      expect([changedReceipt.status, changedReceipt.data.code]).toEqual([409, 'PAYMENT_CONFLICT'])
      const [promoted] = await orders()
      expect(promoted).toMatchObject({ status: 'active', paid_total_cents: 12500, medusa_order_id: expect.any(String) })
      const native = await scope.resolve(Modules.ORDER).retrieveOrder(promoted.medusa_order_id, { relations: ['items','shipping_address'] })
      expect(native.shipping_address).toMatchObject(delivery)
      expect(native.email).toBe(customer.email)
      expect(promoted.customer_email).toBe(customer.email)
      expect((await scope.resolve(Modules.CUSTOMER).retrieveCustomer(customer.id)).email).toBe(customer.email)
      expect((await db.query('SELECT customer_email FROM d4u_custom_payment_card WHERE id=$1',[result.card_id])).rows[0].customer_email).toBe(customer.email)
      const privateValues = /Billing Road|Shipping Road|proxy@example|2065550123|submitted_contact/
      expect(JSON.stringify([settled.data,(await api.get(card,store)).data,
        (await api.get('/store/custom-orders/'+result.draft_id,member)).data])).not.toMatch(privateValues)
      expect(native).toMatchObject({ customer_id: customer.id, metadata: { custom_order_id: result.draft_id, order_kind: 'custom_bespoke' },
        items: [{ requires_shipping: true, variant_id: promoted.variant_id, product_id: promoted.product_id }] })
      expect((await db.query(`SELECT id FROM "order" WHERE metadata->>'custom_order_id'=$1`, [result.draft_id])).rows).toEqual([{ id: native.id }])
      const tranches = (await db.query('SELECT * FROM d4u_custom_payment_tranche WHERE custom_order_id=$1', [result.draft_id])).rows
      expect(tranches).toHaveLength(1)
      expect(tranches[0]).toMatchObject({ payment_card_id: result.card_id, amount_cents: 12500, status: 'captured' })
      const invoiceNumber = 'INV-'+native.display_id
      expect(invoiceNumber).toMatch(/^INV-\d+$/)
      expect(settled.data.receipt.items[0].order_no).toBe(invoiceNumber)
      expect((await api.get(card, store)).data.receipt.items[0].order_no).toBe(invoiceNumber)
      expect((await api.get('/store/custom-orders/' + result.draft_id, member)).data).toMatchObject({
        remaining_balance_cents:83500,order:{order_no:invoiceNumber},
      })
      for (const response of [await api.get('/store/custom-orders', member), await api.get('/admin/custom-orders', admin)])
        expect(response.data.orders).toContainEqual(expect.objectContaining({ id: result.draft_id, paid_total_cents: 12500, status: 'active' }))
      const events = (await db.query('SELECT * FROM d4u_custom_outbox_event WHERE aggregate_id IN ($1,$2)', [result.draft_id, result.card_id])).rows
      expect(events.filter(e => e.delivery_channel === 'customer_email')).toEqual([expect.objectContaining({
        event_type: 'custom_payment_card.settled', payload_json: expect.objectContaining({ recipient: customer.email }),
      })])
      for (const event_type of ['custom_order.promoted','custom_order.payment_recorded','custom_payment_card.settled'])
        expect(events).toContainEqual(expect.objectContaining({ event_type, delivery_channel: 'webhook' }))

      const sent: string[] = []
      const dispatch = () => dispatchPendingCustomOutboxEvents(customizationRuntime(scope),{
        env:{CUSTOM_ORDER_FEISHU_WEBHOOK_URL:'https://open.feishu.cn/open-apis/bot/v2/hook/local-test',
          STAFF_CONSOLE_ORIGIN:'https://staff.example.test',CUSTOM_ORDER_EMAIL_ENABLED:'true',
          PAID_SMTP_HOST:'mail.example.test',PAID_SMTP_USER:'support',PAID_SMTP_PASSWORD:'test'},
        transport:async (_url,init)=>{ sent.push(String(init?.body));return Response.json({code:0}) },
        createTransport:()=>({async sendMail(m:{text:string;to:{address:string}}){
          sent.push(m.text)
          return {accepted:[m.to.address]}
        },close(){}}),
      })
      expect(await dispatch()).toBe(2)
      expect(await dispatch()).toBe(0)
      expect(sent).toHaveLength(2)
      for (const body of sent) {
        expect(body).toContain(invoiceNumber)
        expect(body).not.toContain(result.draft_number)
        expect(body).toContain('125.00 USD')
        expect(body).toContain(design.title)
        expect(body).not.toContain(result.card_token)
      }
      expect(sent.some(body=>body.includes('designer will contact you'))).toBe(true)
      expect(sent.some(body=>body.includes('收到新的高定自助定金'))).toBe(true)

      const bill = (await api.get('/admin/payment-bills/self_serve_deposit/'+result.draft_id,admin)).data
      expect(bill).toMatchObject({display_number:invoiceNumber,customer_name:'Dee Lee',pdf_available:false,
        captured_cents:12500,net_cents:12500,self_serve_deposit:{custom_order_no:result.draft_number,reference_product_title:design.title,
          reference_product_sku:expect.stringMatching(/^published-[78]$/),reference_product_handle:design.handle,
          reference_product_thumbnail_url:design.thumbnail,customer_email:customer.email,customer_phone:'+12125550123',
          customization_notes:'Round stone',preferred_contact:'Email',size_note:'7',metal_preference:'Gold'}})
      expect(JSON.stringify(bill)).not.toContain(result.card_token)
      const submitted = {source:'payment_card_frozen',email:contact.email,provider_id:'paypal_ppcp',payment_intent_id:intent.data.id,
        same_address:false,billing_address:contact.billing_address,shipping_address:delivery,shipping_address_differs:false}
      expect(bill).toMatchObject({shipping_address:delivery,submitted_contact:submitted})
      const staffDetail = async () => (await api.get('/admin/custom-orders/'+result.draft_id,admin)).data
      expect(await staffDetail()).toMatchObject({order:{shipping_address:delivery},payments:[{submitted_contact:submitted}]})
      expect(JSON.stringify([bill,await staffDetail()])).not.toMatch(/gateway_session_json|billing_ip|return_ref|signValue/)
      for (const page of ['orders','invoices','custom-orders']) {
        const operator = await scope.resolve(Modules.USER).createUsers({email:page+'@example.test'})
        await db.query('INSERT INTO d4u_content_record(id,key,payload) VALUES ($1,$2,$3)',
          [randomUUID(),'staff:'+operator.id,{enabled:true,super_admin:false,pages:[page]}])
        const token = sign({actor_id:operator.id,actor_type:'user',auth_identity_id:randomUUID()},
          scope.resolve('configModule').projectConfig.http.jwtSecret!)
        const viewer = {headers:{authorization:'Bearer '+token},validateStatus:()=>true}
        for (const prefix of ['/admin/order-center','/admin/order-center/orders']) {
          const list = await api.get(prefix+'?order_kind=custom&source=storefront_self_serve',viewer)
          expect(list.data).toMatchObject({count:1,orders:[{order_id:native.id,order_no:invoiceNumber,source:'storefront_self_serve'}]})
          const detail = await api.get(prefix+'/'+native.id,viewer)
          expect(detail.data.order.order_no).toBe(invoiceNumber)
          expect(detail.data.order.aliases).toContainEqual({source:'custom_number',value:result.draft_number})
          if (page!=='custom-orders') expect(detail.data.order.allowed_actions).toEqual([])
        }
      }

      const later = async (street:string) => {
        const issued = await api.post('/admin/payment-cards',{items:[{custom_order_id:result.draft_id,amount_cents:2000}]},admin)
        const path = '/store/payment-cards/'+issued.data.access_token+'/payment-intents'
        const next = await api.post(path,{...payment,...contact,idempotency_key:randomUUID(),
          shipping_address:{...delivery,address_1:street}},store)
        expect(next.status).toBe(201)
        provider.paypalNotice(next.data.session.order_id)
        expect((await api.post(path+'/'+next.data.id+'/capture',{},store)).data.status).toBe('settled')
      }
      await later('4 Different Road')
      const afterInstallment = await staffDetail()
      expect(afterInstallment.order.shipping_address).toMatchObject(delivery)
      expect(afterInstallment.payments[1].submitted_contact).toMatchObject({shipping_address_differs:true,shipping_address:{address_1:'4 Different Road'}})
      expect((await api.get('/admin/payment-bills/self_serve_deposit/'+result.draft_id,admin)).data.submitted_contact).toMatchObject(submitted)
      await db.query('UPDATE "order" SET shipping_address_id=NULL WHERE id=$1',[native.id])
      await later('5 Later Road')
      const filled = await staffDetail()
      expect(filled.order.shipping_address.address_1).toBe('5 Later Road')
      expect(filled.payments[2].submitted_contact.shipping_address_differs).toBe(false)
      expect(filled.payments[0].submitted_contact.shipping_address_differs).toBe(true)
      expect((await db.query("SELECT id FROM d4u_order_action WHERE action='verify_address' AND order_id=$1",[native.id])).rows).toHaveLength(0)

      // Authentication and session revocation run before the per-account limiter.
      let limited = await start()
      for (let i = 0; i < 30 && limited.status === 201; i++) limited = await start()
      expect(limited.status).toBe(429)
      expectPrivate(limited)
      expect(limited.data.code).toBe('RATE_LIMITED')
      expect(Number(limited.headers['retry-after'])).toBeGreaterThan(0)
      await revokeCustomer(db, customer.id, 'logout')
      for (const path of [url, '/store/CUSTOM-ORDERS/self-serve-deposit']) {
        const revoked = await api.post(path, { ...brief, idempotency_key: keyValue }, member)
        expect([revoked.status, revoked.data.code]).toEqual([401, 'SESSION_REVOKED'])
        expectPrivate(revoked)
      }

      // Exercise unpaid replays under a separate buyer's rate limit.
      await put(quote)
      const other = await scope.resolve(Modules.CUSTOMER).createCustomers({ email: 'other@example.test', has_account: true })
      const buyer = await newSession(db, medusaAccount(scope), other.id)
      const otherMember = { ...store, headers: { ...store.headers, authorization: 'Bearer ' + buyer.access_token } }
      const staleCheckout = async (invalidate: (card: SelfServeDepositResponse) => Promise<unknown>, code: string) => {
        const body = { ...brief, idempotency_key: randomUUID() }
        const issued = await api.post(url, body, otherMember)
        expect(issued.status).toBe(201)
        await invalidate(issued.data)
        const retry = await api.post(url, body, otherMember)
        expect([retry.status, retry.data.code]).toEqual([409, code])
      }
      await staleCheckout(({ card_id }) => db.query('UPDATE d4u_custom_payment_card SET expires_at=now() WHERE id=$1', [card_id]), 'CARD_EXPIRED')
      await staleCheckout(({ card_id }) => db.query("UPDATE d4u_custom_payment_card SET status='expired' WHERE id=$1", [card_id]), 'CARD_EXPIRED')
      await staleCheckout(({ card_id }) => api.post('/admin/payment-cards/' + card_id + '/cancel', {}, admin), 'PAYMENT_CONFLICT')
      await staleCheckout(({ draft_id }) => api.post('/admin/custom-orders/' + draft_id + '/cancel',
        { reason: 'Buyer cancelled the design' }, admin), 'PAYMENT_CONFLICT')
    })
  },
})
