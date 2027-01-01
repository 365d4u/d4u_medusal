import assert from 'node:assert/strict'
import { spawn, type ChildProcess } from 'node:child_process'
import http from 'node:http'
import net from 'node:net'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { chromium } from 'playwright'
import {
  CommsTestSend,
  DEFAULT_SMS_HOSTS,
  SmsChannelWrite,
  analyzeSmsText,
  type CommsDeliveryLog,
  type CommsTemplate,
  type InternalRecipientsRead,
  type SmsChannelRead,
  type SmsSuppression,
} from '@d4u/contracts'

const THIS_DIR = path.dirname(fileURLToPath(import.meta.url))
const ADMIN_ROOT = path.resolve(THIS_DIR, '../..')

function getFreePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const srv = net.createServer()
    srv.unref()
    srv.on('error', reject)
    srv.listen(0, '127.0.0.1', () => {
      const addr = srv.address()
      const port = typeof addr === 'object' && addr ? addr.port : 0
      srv.close(err => (err ? reject(err) : resolve(port)))
    })
  })
}

async function waitForHttp(url: string, timeoutMs = 30_000): Promise<void> {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    try {
      const res = await fetch(url)
      if (res.status > 0) return
    } catch {
      // Wait for bind
    }
    await new Promise(r => setTimeout(r, 250))
  }
  throw new Error(`Timed out waiting for ${url}`)
}

function readJsonBody(req: http.IncomingMessage): Promise<Record<string, unknown>> {
  return new Promise(resolve => {
    const chunks: Buffer[] = []
    req.on('data', chunk => chunks.push(Buffer.from(chunk)))
    req.on('end', () => {
      const raw = Buffer.concat(chunks).toString('utf8')
      if (!raw) return resolve({})
      try {
        resolve(JSON.parse(raw) as Record<string, unknown>)
      } catch {
        resolve({})
      }
    })
  })
}

function createCommsMockMedusa() {
  const templates: CommsTemplate[] = [
    {
      template_key: 'invoice',
      channel: 'email',
      name: 'Invoice / payment link',
      category: 'order_payment',
      enabled: true,
      subject: 'Invoice #{{ORDER_ID}}',
      body_html: '<p>Hello, your invoice for {{PRODUCT}} ({{PRICE}}) is ready.</p>',
      body_text: 'Invoice #{{ORDER_ID}} for {{PRODUCT}}',
      use_brand_layout: true,
      allowed_variables: ['SUBJECT', 'CONTENT', 'TEXT', 'ORDER_ID', 'PAY_URL', 'PRICE', 'PRODUCT'],
      compliance_scope: 'account_notification',
      is_customized: false,
      version: 1,
      updated_by: null,
      updated_at: null,
    },
    {
      template_key: 'account_auth_code',
      channel: 'email',
      name: 'Account verification code',
      category: 'auth_security',
      enabled: true,
      subject: 'Your verification code',
      body_html: '{{CONTENT}}',
      body_text: '{{TEXT}}',
      use_brand_layout: true,
      allowed_variables: ['SUBJECT', 'CONTENT', 'TEXT', 'CODE', 'PURPOSE'],
      compliance_scope: 'auth_otp',
      is_customized: false,
      version: 0,
      updated_by: null,
      updated_at: null,
    },
    {
      template_key: 'sms_order_shipped',
      channel: 'sms',
      name: 'Order shipped',
      category: 'delivery',
      enabled: true,
      subject: null,
      body_html: null,
      body_text: '365D4U: Your order has shipped. Track it here: {{TRACKING_URL}} Reply STOP to opt out.',
      use_brand_layout: false,
      allowed_variables: ['TRACKING_URL'],
      compliance_scope: 'delivery_notification',
      is_customized: false,
      version: 0,
      updated_by: null,
      updated_at: null,
    },
    {
      template_key: 'sms_order_delivered',
      channel: 'sms',
      name: 'Order delivered',
      category: 'delivery',
      enabled: true,
      subject: null,
      body_html: null,
      body_text: '365D4U: Your package has been delivered. Reply if you need help. Reply STOP to opt out.',
      use_brand_layout: false,
      allowed_variables: [],
      compliance_scope: 'delivery_notification',
      is_customized: false,
      version: 0,
      updated_by: null,
      updated_at: null,
    },
    {
      template_key: 'sms_customer_support_reply',
      channel: 'sms',
      name: 'Customer support reply',
      category: 'manual_support',
      enabled: true,
      subject: null,
      body_html: null,
      body_text: '365D4U Support: {{MESSAGE}} Reply STOP to opt out.',
      use_brand_layout: false,
      allowed_variables: ['MESSAGE'],
      compliance_scope: 'customer_care',
      is_customized: false,
      version: 0,
      updated_by: null,
      updated_at: null,
    },
    {
      template_key: 'sms_custom_update',
      channel: 'sms',
      name: 'Custom order update',
      category: 'custom_fulfillment',
      enabled: false,
      subject: null,
      body_html: null,
      body_text: '365D4U: Your custom order has an update. Please check your account. Reply STOP to opt out.',
      use_brand_layout: false,
      allowed_variables: [],
      compliance_scope: 'customer_care',
      is_customized: false,
      version: 0,
      updated_by: null,
      updated_at: null,
    },
  ]

  let smsChannel: SmsChannelRead = {
    version: 2,
    provider_mode: 'dry_run',
    from_number: '+18005550100',
    messaging_profile_id: 'prof_test_1',
    campaign_id: 'camp_test_1',
    us_ca_only: true,
    allowed_link_hosts: [...DEFAULT_SMS_HOSTS],
    webhook_enabled: false,
    crm_api_base_url: null,
    crm_token_url: null,
    crm_client_id: null,
    zernio_api_base_url: 'https://api.zernio.com',
    zernio_account_id: null,
    routing_policy: {
      default_provider: 'telnyx',
      default_channel_account_id: null,
      fallback_provider: null,
      fallback_channel_account_id: null,
      template_overrides: {},
    },
    has_api_key: true,
    api_key_masked: '••••9a2f',
    has_webhook_secret: false,
    has_crm_client_secret: false,
    crm_client_secret_masked: null,
    has_crm_bearer_token: true,
    crm_bearer_token_masked: '••••bt88',
    has_crm_webhook_secret: false,
    crm_webhook_secret_masked: null,
    has_zernio_api_key: false,
    zernio_api_key_masked: null,
    updated_at: '2026-12-28T01:00:00.000Z',
    updated_by: 'usr_mgr',
  }

  let internalRecipients: InternalRecipientsRead = {
    version: 1,
    payment_internal: { production: ['finance@365d4u.com'], test: ['qa@365d4u.com'] },
    invoice_copy: { production: [], test: [] },
    payment_hold: { production: [], test: [] },
    klarna_alert: { production: [], test: [] },
    updated_at: '2026-12-28T01:00:00.000Z',
    updated_by: 'usr_mgr',
  }

  const deliveryLogs: CommsDeliveryLog[] = [
    {
      id: '66666666-6666-4666-8666-666666666666',
      channel: 'sms',
      template_key: 'sms_order_shipped',
      recipient_masked: '+1***0188',
      order_no: '200202',
      provider: 'crm_gateway',
      provider_message_id: 'crm_msg_200202',
      status: 'delivered',
      error_code: null,
      error_message: null,
      segment_count: 1,
      is_test: false,
      created_at: '2026-12-28T05:10:00.000Z',
      updated_at: '2026-12-28T05:10:05.000Z',
      can_retry: false,
      meta_json: {
        via: 'crm_gateway',
        provider: 'zernio',
        primaryProvider: 'telnyx',
        fallbackReason: 'provider_unavailable',
      },
    },
    {
      id: '11111111-1111-4111-8111-111111111111',
      channel: 'sms',
      template_key: 'sms_custom_update',
      recipient_masked: '+1***0199',
      order_no: '200101',
      provider: 'telnyx',
      provider_message_id: null,
      status: 'failed',
      error_code: 'provider_unavailable',
      error_message: null,
      segment_count: 1,
      is_test: false,
      created_at: '2026-12-28T05:00:00.000Z',
      updated_at: '2026-12-28T05:00:00.000Z',
      can_retry: true,
    },
    {
      id: '22222222-2222-4222-8222-222222222222',
      channel: 'email',
      template_key: 'account_auth_code',
      recipient_masked: 'a***@example.com',
      order_no: null,
      provider: 'smtp',
      provider_message_id: '<msg2@365d4u.com>',
      status: 'sent',
      error_code: null,
      error_message: null,
      segment_count: null,
      is_test: false,
      created_at: '2026-12-28T04:30:00.000Z',
      updated_at: '2026-12-28T04:30:00.000Z',
      can_retry: false,
    },
    {
      id: '55555555-5555-4555-a555-555555555555',
      channel: 'email',
      template_key: 'invoice',
      recipient_masked: 'l***@example.com',
      order_no: '190088',
      provider: 'smtp_legacy',
      provider_message_id: 'legacy-msg-190088',
      status: 'delivered',
      error_code: null,
      error_message: null,
      segment_count: null,
      is_test: false,
      created_at: '2026-12-20T04:30:00.000Z',
      updated_at: '2026-12-20T04:30:00.000Z',
      can_retry: false,
    },
  ]

  const suppressions: SmsSuppression[] = [
    {
      phone_e164: '+14155550111',
      reason: 'stop',
      source: 'telnyx:webhook',
      note: 'Customer replied STOP',
      created_at: '2026-12-27T10:00:00.000Z',
      updated_at: '2026-12-27T10:00:00.000Z',
    },
    {
      phone_e164: '+14155550122',
      reason: 'admin_block',
      source: 'admin:usr_mgr',
      note: 'Requested no SMS',
      created_at: '2026-12-27T12:00:00.000Z',
      updated_at: '2026-12-27T12:00:00.000Z',
    },
  ]

  let failFirstInvoiceSave409 = true
  const captured = {
    smsChannelPuts: [] as Record<string, unknown>[],
    recipientsPuts: [] as Record<string, unknown>[],
    testSends: [] as Record<string, unknown>[],
    retriedIds: [] as string[],
    deletedSuppressions: [] as string[],
    forbiddenOrUnexpectedStatuses: [] as Array<{ method: string; path: string; status: number }>,
    previewCallsByViewer: 0,
  }

  const server = http.createServer(async (req, res) => {
    const reqUrl = new URL(req.url || '/', 'http://127.0.0.1')
    const pathname = reqUrl.pathname
    const method = (req.method || 'GET').toUpperCase()
    const sendJson = (status: number, body: unknown) => {
      if (status === 403 || status >= 500) {
        captured.forbiddenOrUnexpectedStatuses.push({ method, path: pathname, status })
      }
      res.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'private, no-store' })
      res.end(JSON.stringify(body))
    }

    if (pathname === '/auth/user/emailpass' && method === 'POST') {
      const body = await readJsonBody(req)
      if (body.email === 'manager@365d4u.com') return sendJson(200, { token: 'tok_manager' })
      if (body.email === 'viewer@365d4u.com') return sendJson(200, { token: 'tok_viewer' })
      if (body.email === 'orders@365d4u.com') return sendJson(200, { token: 'tok_orders' })
      return sendJson(401, { message: 'Invalid credentials' })
    }

    const token = (req.headers.authorization || '').replace(/^Bearer\s+/i, '').trim()
    if (!token) return sendJson(401, { code: 'auth_required' })

    const role =
      token === 'tok_manager' ? 'manager' : token === 'tok_viewer' ? 'viewer' : 'orders'

    if (pathname === '/admin/staff-access/me' && method === 'GET') {
      const pages =
        role === 'manager'
          ? ['email-log', 'email-manage', 'store-settings']
          : role === 'viewer'
            ? ['email-log']
            : ['orders']
      return sendJson(200, {
        grant: {
          enabled: true,
          super_admin: false,
          pages,
          create_invoices: false,
          manage_payment_limit: false,
          custom_order_role: 'staff',
        },
        auth_provider: 'feishu',
        iam_profile: {
          subject: `sub_${role}`,
          display_name: role === 'manager' ? 'Comms Manager' : role === 'viewer' ? 'Log Viewer' : 'Orders Staff',
          email: `${role}@365d4u.com`,
          avatar_url: null,
        },
        pages: [],
      })
    }

    if (pathname === '/admin/users/me' && method === 'GET') {
      return sendJson(200, {
        user: {
          id: `usr_${role}`,
          email: `${role}@365d4u.com`,
          first_name: role,
          last_name: 'Staff',
        },
      })
    }

    // Legacy email-management GET for legacy archive sub-view in Tab 3
    if (pathname === '/admin/email-management' && method === 'GET') {
      return sendJson(200, {
        emails: [
          {
            id: 'legacy_eml_190088',
            type: 'Invoice',
            recipient: 'legacy@example.com',
            order_number: '190088',
            state: 'delivered',
            attempts: '1',
            created_at: '2026-12-20T04:30:00.000Z',
            sent_at: '2026-12-20T04:30:02.000Z',
            mail: { subject: 'Legacy Invoice #190088', html: '<p>Legacy invoice</p>' },
          },
        ],
        count: 1,
        limit: 25,
        offset: 0,
      })
    }
    if (pathname === '/admin/store-management/website' && method === 'GET') {
      return sendJson(200, { settings: {}, revision: 'rev_1' })
    }

    // Enforce backend Stage 1 RBAC on /admin/comms/*
    if (pathname.startsWith('/admin/comms/')) {
      const canRead = role === 'manager' || role === 'viewer'
      const canWrite = role === 'manager'
      if (method === 'GET' && !canRead) return sendJson(403, { code: 'forbidden' })
      if (method !== 'GET' && !canWrite) {
        if (pathname.endsWith('/preview') && role === 'viewer') {
          captured.previewCallsByViewer++
        }
        return sendJson(403, { code: 'forbidden' })
      }
    }

    if (pathname === '/admin/comms/overview' && method === 'GET') {
      return sendJson(200, {
        sms_channel: smsChannel,
        internal_recipients: internalRecipients,
        smtp_configured: true,
        stats_7d: [
          { channel: 'email', status: 'sent', count: 14 },
          { channel: 'sms', status: 'failed', count: 1 },
        ],
        suppression_count: suppressions.length,
      })
    }

    if (pathname === '/admin/comms/channels' && method === 'GET') {
      return sendJson(200, { sms_channel: smsChannel, internal_recipients: internalRecipients })
    }

    if (pathname === '/admin/comms/channels/sms_channel' && method === 'PUT') {
      const body = await readJsonBody(req)
      captured.smsChannelPuts.push(body)
      const parsedRes = SmsChannelWrite.safeParse(body)
      if (!parsedRes.success) {
        return sendJson(400, {
          code: 'invalid_input',
          fields: parsedRes.error.issues.map(i => i.path.join('.')),
        })
      }
      const parsed = parsedRes.data
      if (parsed.version !== smsChannel.version) {
        return sendJson(409, { code: 'version_conflict' })
      }
      const updateMaskedSecret = (
        incoming: string | null | undefined,
        prevHas: boolean,
        prevMask: string | null
      ): [boolean, string | null] => {
        if (incoming === null) return [false, null]
        if (typeof incoming === 'string') return [true, '••••' + incoming.slice(-4)]
        return [prevHas, prevMask]
      }
      const [hasApiKey, apiKeyMasked] = updateMaskedSecret(
        parsed.api_key,
        smsChannel.has_api_key,
        smsChannel.api_key_masked
      )
      const [hasCrmClientSecret, crmClientSecretMasked] = updateMaskedSecret(
        parsed.crm_client_secret,
        smsChannel.has_crm_client_secret,
        smsChannel.crm_client_secret_masked
      )
      const [hasCrmBearerToken, crmBearerTokenMasked] = updateMaskedSecret(
        parsed.crm_bearer_token,
        smsChannel.has_crm_bearer_token,
        smsChannel.crm_bearer_token_masked
      )
      const [hasCrmWebhookSecret, crmWebhookSecretMasked] = updateMaskedSecret(
        parsed.crm_webhook_secret,
        smsChannel.has_crm_webhook_secret,
        smsChannel.crm_webhook_secret_masked
      )
      const [hasZernioApiKey, zernioApiKeyMasked] = updateMaskedSecret(
        parsed.zernio_api_key,
        smsChannel.has_zernio_api_key,
        smsChannel.zernio_api_key_masked
      )
      smsChannel = {
        ...smsChannel,
        provider_mode: parsed.provider_mode,
        from_number: parsed.from_number,
        messaging_profile_id: parsed.messaging_profile_id,
        campaign_id: parsed.campaign_id,
        us_ca_only: parsed.us_ca_only,
        allowed_link_hosts: parsed.allowed_link_hosts,
        webhook_enabled: parsed.webhook_enabled,
        crm_api_base_url: parsed.crm_api_base_url,
        crm_token_url: parsed.crm_token_url,
        crm_client_id: parsed.crm_client_id,
        zernio_api_base_url: parsed.zernio_api_base_url,
        zernio_account_id: parsed.zernio_account_id,
        routing_policy: parsed.routing_policy,
        has_api_key: hasApiKey,
        api_key_masked: apiKeyMasked,
        has_webhook_secret:
          parsed.webhook_secret === null
            ? false
            : parsed.webhook_secret
              ? true
              : smsChannel.has_webhook_secret,
        has_crm_client_secret: hasCrmClientSecret,
        crm_client_secret_masked: crmClientSecretMasked,
        has_crm_bearer_token: hasCrmBearerToken,
        crm_bearer_token_masked: crmBearerTokenMasked,
        has_crm_webhook_secret: hasCrmWebhookSecret,
        crm_webhook_secret_masked: crmWebhookSecretMasked,
        has_zernio_api_key: hasZernioApiKey,
        zernio_api_key_masked: zernioApiKeyMasked,
        version: smsChannel.version + 1,
        updated_at: `2026-12-28T06:00:0${smsChannel.version}.000Z`,
        updated_by: 'usr_manager',
      }
      return sendJson(200, smsChannel)
    }

    if (pathname === '/admin/comms/channels/internal_recipients' && method === 'PUT') {
      const body = await readJsonBody(req)
      captured.recipientsPuts.push(body)
      if (body.version !== internalRecipients.version) {
        return sendJson(409, { code: 'version_conflict' })
      }
      internalRecipients = {
        ...internalRecipients,
        payment_internal: body.payment_internal as InternalRecipientsRead['payment_internal'],
        invoice_copy: body.invoice_copy as InternalRecipientsRead['invoice_copy'],
        payment_hold: body.payment_hold as InternalRecipientsRead['payment_hold'],
        klarna_alert: body.klarna_alert as InternalRecipientsRead['klarna_alert'],
        version: internalRecipients.version + 1,
        updated_at: '2026-12-28T06:00:00.000Z',
        updated_by: 'usr_manager',
      }
      return sendJson(200, internalRecipients)
    }

    if (pathname === '/admin/comms/templates' && method === 'GET') {
      return sendJson(200, { templates })
    }

    const previewMatch = /^\/admin\/comms\/templates\/(email|sms)\/([a-z0-9_]+)\/preview$/.exec(pathname)
    if (previewMatch && method === 'POST') {
      const [, ch, key] = previewMatch
      const tpl = templates.find(t => t.channel === ch && t.template_key === key)
      if (!tpl) return sendJson(404, { code: 'unknown_template' })
      const body = await readJsonBody(req)
      const draft = (body.draft || {}) as Partial<CommsTemplate>
      if (ch === 'email') {
        const subject = String(draft.subject ?? tpl.subject ?? '').replace('{{ORDER_ID}}', '200001')
        const htmlBody = String(draft.body_html ?? tpl.body_html ?? '')
          .replace('{{PRODUCT}}', 'Custom Ring')
          .replace('{{PRICE}}', '$100.00')
        return sendJson(200, {
          subject,
          html: `<!doctype html><html><body><div class="mail-card"><h1>${subject}</h1>${htmlBody}</div></body></html>`,
          text: subject,
        })
      }
      const text = String(draft.body_text ?? tpl.body_text ?? '')
      return sendJson(200, {
        text,
        analysis: analyzeSmsText(text, { allowed_link_hosts: smsChannel.allowed_link_hosts }),
      })
    }

    const resetMatch = /^\/admin\/comms\/templates\/(email|sms)\/([a-z0-9_]+)\/reset$/.exec(pathname)
    if (resetMatch && method === 'POST') {
      const [, ch, key] = resetMatch
      const idx = templates.findIndex(t => t.channel === ch && t.template_key === key)
      if (idx < 0) return sendJson(404, { code: 'unknown_template' })
      const body = await readJsonBody(req)
      if (body.version !== templates[idx].version) return sendJson(409, { code: 'version_conflict' })
      templates[idx] = {
        ...templates[idx],
        subject: ch === 'email' ? 'Invoice #{{ORDER_ID}}' : null,
        body_html: ch === 'email' ? '<p>Hello, your invoice for {{PRODUCT}} ({{PRICE}}) is ready.</p>' : null,
        is_customized: false,
        version: templates[idx].version + 1,
        updated_at: '2026-12-28T06:05:00.000Z',
        updated_by: 'usr_manager',
      }
      return sendJson(200, templates[idx])
    }

    const tplMatch = /^\/admin\/comms\/templates\/(email|sms)\/([a-z0-9_]+)$/.exec(pathname)
    if (tplMatch && method === 'PUT') {
      const [, ch, key] = tplMatch
      const idx = templates.findIndex(t => t.channel === ch && t.template_key === key)
      if (idx < 0) return sendJson(404, { code: 'unknown_template' })
      const body = await readJsonBody(req)
      if (key === 'invoice' && failFirstInvoiceSave409) {
        failFirstInvoiceSave409 = false
        templates[idx] = { ...templates[idx], version: templates[idx].version + 1 }
        return sendJson(409, { code: 'version_conflict' })
      }
      if (body.version !== templates[idx].version) return sendJson(409, { code: 'version_conflict' })
      templates[idx] = {
        ...templates[idx],
        enabled: Boolean(body.enabled),
        subject: (body.subject as string | null) ?? null,
        body_html: (body.body_html as string | null) ?? null,
        body_text: (body.body_text as string | null) ?? null,
        use_brand_layout: Boolean(body.use_brand_layout),
        is_customized: true,
        version: templates[idx].version + 1,
        updated_at: '2026-12-28T06:02:00.000Z',
        updated_by: 'usr_manager',
      }
      return sendJson(200, templates[idx])
    }

    if (pathname === '/admin/comms/test-send' && method === 'POST') {
      const body = await readJsonBody(req)
      const parsedRes = CommsTestSend.safeParse(body)
      if (!parsedRes.success) {
        return sendJson(400, {
          code: 'invalid_input',
          fields: parsedRes.error.issues.map(i => i.path.join('.')),
        })
      }
      captured.testSends.push(body)
      const seq = captured.testSends.length
      const id = `33333333-3333-4333-8333-33333333330${seq}`
      const status = body.dry_run !== false ? 'dry_run' : 'sent'
      deliveryLogs.unshift({
        id,
        channel: body.channel as 'email' | 'sms',
        template_key: String(body.template_key),
        recipient_masked:
          body.channel === 'email' ? 't***@365d4u.com' : '+1***0199',
        order_no: null,
        provider:
          body.channel === 'email'
            ? 'smtp'
            : smsChannel.provider_mode === 'crm_gateway'
              ? 'crm_gateway'
              : 'dry_run',
        provider_message_id: null,
        status,
        error_code: null,
        error_message: null,
        segment_count: body.channel === 'sms' ? 1 : null,
        is_test: true,
        created_at: `2026-12-28T06:10:0${seq}.000Z`,
        updated_at: `2026-12-28T06:10:0${seq}.000Z`,
        can_retry: false,
        ...(parsedRes.data.channel === 'sms' && parsedRes.data.provider_override && smsChannel.provider_mode === 'crm_gateway'
          ? {
              meta_json: {
                via: 'crm_gateway' as const,
                provider: parsedRes.data.provider_override,
                primaryProvider: parsedRes.data.provider_override,
              },
            }
          : {}),
      })
      return sendJson(200, { id, status, error_code: null })
    }

    if (pathname === '/admin/comms/logs' && method === 'GET') {
      const ch = reqUrl.searchParams.get('channel')
      const st = reqUrl.searchParams.get('status')
      const q = (reqUrl.searchParams.get('q') || '').trim().toLowerCase()
      const filtered = deliveryLogs.filter(entry => {
        if (ch && entry.channel !== ch) return false
        if (st && entry.status !== st) return false
        if (q) {
          const hay = `${entry.id} ${entry.order_no ?? ''} ${entry.recipient_masked} ${entry.template_key}`.toLowerCase()
          if (!hay.includes(q)) return false
        }
        return true
      })
      return sendJson(200, { logs: filtered, count: filtered.length, limit: 25, offset: 0 })
    }

    const retryMatch = /^\/admin\/comms\/logs\/([0-9a-f-]+)\/retry$/i.exec(pathname)
    if (retryMatch && method === 'POST') {
      const id = retryMatch[1]
      captured.retriedIds.push(id)
      const entry = deliveryLogs.find(item => item.id === id)
      if (!entry || !entry.can_retry) return sendJson(409, { code: 'unsafe_retry' })
      entry.can_retry = false
      const retryId = '44444444-4444-4444-8444-444444444444'
      deliveryLogs.unshift({
        ...entry,
        id: retryId,
        status: 'queued',
        error_code: null,
        can_retry: false,
        created_at: '2026-12-28T06:15:00.000Z',
        updated_at: '2026-12-28T06:15:00.000Z',
      })
      return sendJson(200, { id: retryId, status: 'queued', error_code: null })
    }

    if (pathname === '/admin/comms/sms-suppressions' && method === 'GET') {
      const q = (reqUrl.searchParams.get('q') || '').trim()
      const filtered = q
        ? suppressions.filter(item => item.phone_e164.includes(q))
        : suppressions
      return sendJson(200, { suppressions: filtered, count: filtered.length, limit: 25, offset: 0 })
    }

    if (pathname === '/admin/comms/sms-suppressions' && method === 'POST') {
      const body = await readJsonBody(req)
      const phone = String(body.phone_e164 || '')
      const existing = suppressions.find(item => item.phone_e164 === phone)
      if (existing && existing.reason !== 'admin_block') {
        return sendJson(409, { code: 'carrier_opt_out_protected' })
      }
      const next: SmsSuppression = {
        phone_e164: phone,
        reason: 'admin_block',
        source: 'admin:usr_manager',
        note: (body.note as string | null) ?? null,
        created_at: '2026-12-28T06:20:00.000Z',
        updated_at: '2026-12-28T06:20:00.000Z',
      }
      if (existing) Object.assign(existing, next)
      else suppressions.unshift(next)
      return sendJson(200, next)
    }

    const delSuppMatch = /^\/admin\/comms\/sms-suppressions\/(.+)$/.exec(pathname)
    if (delSuppMatch && method === 'DELETE') {
      const phone = decodeURIComponent(delSuppMatch[1])
      captured.deletedSuppressions.push(phone)
      const idx = suppressions.findIndex(item => item.phone_e164 === phone)
      if (idx < 0 || suppressions[idx].reason !== 'admin_block') {
        return sendJson(409, { code: 'admin_block_required' })
      }
      suppressions.splice(idx, 1)
      return sendJson(200, { phone_e164: phone })
    }

    return sendJson(404, { message: 'Not found' })
  })

  return { server, captured }
}

async function loginAs(
  page: import('playwright').Page,
  baseUrl: string,
  email: string
): Promise<void> {
  const loginRes = await page.request.post(`${baseUrl}/api/auth/login`, {
    data: { email, password: 'demo' },
    headers: { Origin: baseUrl },
  })
  assert.equal(loginRes.status(), 200, `Login failed for ${email}: ${await loginRes.text()}`)
}

test('Item 899 Stage 2 Comms Center E2E: 3 tabs, SMS phone/host/segment checks, test send, 409 lock, secret preservation, logs/retry, opt-outs & read-only RBAC', async () => {
  const medusaPort = await getFreePort()
  const adminPort = await getFreePort()
  const mock = createCommsMockMedusa()
  await new Promise<void>(resolve => mock.server.listen(medusaPort, '127.0.0.1', resolve))

  let adminProc: ChildProcess | null = null
  const browser = await chromium.launch()
  try {
    adminProc = spawn(
      process.execPath,
      [
        path.join(ADMIN_ROOT, 'node_modules/next/dist/bin/next'),
        'start',
        '-H',
        '127.0.0.1',
        '-p',
        String(adminPort),
      ],
      {
        cwd: ADMIN_ROOT,
        env: {
          ...process.env,
          NODE_ENV: 'production',
          MEDUSA_BACKEND_URL: `http://127.0.0.1:${medusaPort}`,
          ADMIN_EMERGENCY_PASSWORD_LOGIN: '1',
        },
        stdio: ['ignore', 'pipe', 'pipe'],
      }
    )

    const baseUrl = `http://127.0.0.1:${adminPort}`
    await waitForHttp(`${baseUrl}/login`)

    // =========================================================================
    // 1. Manager (`email-manage`) full workflow across all 3 tabs
    // =========================================================================
    const mgrContext = await browser.newContext({ viewport: { width: 1440, height: 900 } })
    const page = await mgrContext.newPage()
    const consoleErrors: string[] = []
    const pageErrors: string[] = []
    page.on('console', msg => {
      if (msg.type() === 'error') consoleErrors.push(msg.text())
    })
    page.on('pageerror', err => pageErrors.push(err.message))
    page.on('dialog', d => void d.accept())

    await loginAs(page, baseUrl, 'manager@365d4u.com')

    // Verify /settings/store redirects cleanly to /settings/storefront and legacy email bookmarks redirect to /settings/comms
    await page.goto(`${baseUrl}/settings/store`, { waitUntil: 'networkidle' })
    await page.waitForURL(url => url.pathname.endsWith('/settings/storefront'))
    await page.waitForSelector('[data-testid="storefront-settings-page"]')
    assert.equal(await page.locator('[data-testid="store-tab-email"]').count(), 0)
    assert.equal(await page.locator('[data-testid="email-log-panel"]').count(), 0)

    await page.goto(`${baseUrl}/settings/store?tab=email-log`, { waitUntil: 'networkidle' })
    await page.waitForURL(url => url.pathname.endsWith('/settings/comms') && url.searchParams.get('tab') === 'logs')
    await page.waitForSelector('[data-testid="comms-logs-tab"]')
    // Verify merged legacy archive row appears in unified logs AND legacy detail sub-view works
    await page.waitForSelector('[data-testid="comms-log-row-55555555-5555-4555-a555-555555555555"]')
    await page.click('[data-testid="comms-logs-view-legacy"]')
    await page.waitForSelector('[data-testid="email-log-row-legacy_eml_190088"]')
    await page.click('[data-testid="comms-logs-view-unified"]')

    await page.goto(`${baseUrl}/settings/store?tab=email`, { waitUntil: 'networkidle' })
    await page.waitForURL(url => url.pathname.endsWith('/settings/comms') && !url.searchParams.get('tab'))
    await page.waitForSelector('[data-testid="comms-center-workbench"]')

    // Tab 1: Email template preview + 409 optimistic lock conflict + retry save + reset
    await page.waitForSelector('[data-testid="comms-email-preview-iframe"]')
    await page.fill('[data-testid="comms-email-subject-input"]', 'Updated Invoice #{{ORDER_ID}}')
    await page.waitForFunction(() => {
      const el = document.querySelector('[data-testid="comms-email-preview-subject"]')
      return el?.textContent?.includes('Updated Invoice #200001')
    })

    // First save hits 409 version_conflict -> conflict banner shown
    await page.click('[data-testid="comms-template-save-btn"]')
    await page.waitForSelector('[data-testid="comms-template-conflict-alert"]')
    await page.click('[data-testid="comms-template-conflict-reload"]')
    await page.waitForSelector('[data-testid="comms-template-conflict-alert"]', {
      state: 'detached',
    })

    // Re-edit and save cleanly with refreshed version
    await page.fill('[data-testid="comms-email-subject-input"]', 'Fresh Invoice #{{ORDER_ID}}')
    await page.click('[data-testid="comms-template-save-btn"]')
    await page.waitForFunction(() => {
      const card = document.querySelector('[data-testid="comms-template-editor-card"]')
      return card?.textContent?.includes('v3')
    })

    // Reset back to default
    await page.click('[data-testid="comms-template-reset-btn"]')
    await page.waitForFunction(() => {
      const input = document.querySelector(
        '[data-testid="comms-email-subject-input"]'
      ) as HTMLInputElement | null
      return input?.value === 'Invoice #{{ORDER_ID}}'
    })

    // Switch to SMS templates: check phone RED blocker, host YELLOW warning, and UCS-2 segments
    await page.click('[data-testid="comms-filter-sms"]')
    await page.click('[data-testid="comms-template-item-sms-sms_custom_update"]')
    await page.waitForSelector('[data-testid="comms-sms-bubble-preview"]')
    await page.waitForSelector('[data-testid="sms-compliance-ok"]')

    // Inject embedded phone -> RED blocker appears and Save button is disabled
    await page.fill(
      '[data-testid="comms-sms-body-input"]',
      '365D4U: Please call 415-555-0199 for assistance. Reply STOP to opt out.'
    )
    await page.waitForSelector('[data-testid="sms-compliance-error-phone"]')
    assert.equal(await page.isDisabled('[data-testid="comms-template-save-btn"]'), true)

    // Inject unapproved URL + Chinese text -> YELLOW warning & UCS-2 70/67 hint
    await page.fill(
      '[data-testid="comms-sms-body-input"]',
      '365D4U 定制提醒：请访问 https://evil-short.example/abc 查看最新进展，并核对您的订单。回复 STOP 退订。'
    )
    await page.waitForSelector('[data-testid="sms-compliance-warning-hosts"]')
    const segText = await page.textContent('[data-testid="comms-sms-segment-summary"]')
    assert.match(segText || '', /70/)

    // Restore compliant SMS text and open Test Send modal
    await page.fill(
      '[data-testid="comms-sms-body-input"]',
      '365D4U: Your custom order has an update. Reply STOP to opt out.'
    )
    await page.waitForSelector('[data-testid="sms-compliance-ok"]')
    await page.click('[data-testid="comms-open-test-send-btn"]')
    await page.waitForSelector('[data-testid="comms-test-send-dialog"]')
    await page.fill('[data-testid="comms-test-recipient-input"]', '4155550199')
    await page.click('[data-testid="comms-test-send-submit"]')
    await page.waitForSelector('[data-testid="comms-test-send-result"]')
    assert.equal(mock.captured.testSends.length, 1)
    assert.equal(mock.captured.testSends[0].dry_run, true)
    assert.equal(mock.captured.testSends[0].recipient, '+14155550199')
    await page.keyboard.press('Escape')

    // Tab 2: Internal Recipients & SMS Channel (masked secret preservation)
    await page.click('[data-testid="comms-tab-channels"]')
    await page.waitForSelector('[data-testid="comms-internal-recipients-card"]')
    await page.waitForSelector('[data-testid="comms-smtp-status-badge"]')
    await page.fill(
      '[data-testid="comms-recipient-payment_internal-production"]',
      'ops@365d4u.com, finance@365d4u.com'
    )
    await page.click('[data-testid="comms-save-recipients-btn"]')
    await page.waitForFunction(() => {
      const card = document.querySelector('[data-testid="comms-internal-recipients-card"]')
      return card?.textContent?.includes('v2')
    })
    assert.equal(mock.captured.recipientsPuts.length, 1)

    // Switch SMS mode to Telnyx, verify masked key badge shown, save without editing key -> key omitted!
    await page.click('[data-testid="comms-sms-mode-option-telnyx"]')
    await page.waitForSelector('[data-testid="comms-sms-api-key-masked"]')
    const maskedText = await page.textContent('[data-testid="comms-sms-api-key-masked"]')
    assert.match(maskedText || '', /••••9a2f/)
    await page.fill('[data-testid="comms-sms-campaign-id-input"]', 'camp_live_88')
    await page.click('[data-testid="comms-save-sms-channel-btn"]')
    await page.waitForFunction(() => {
      const card = document.querySelector('[data-testid="comms-sms-channel-card"]')
      return card?.textContent?.includes('v3')
    })
    assert.equal(mock.captured.smsChannelPuts.length, 1)
    assert.equal('api_key' in mock.captured.smsChannelPuts[0], false)
    assert.equal(mock.captured.smsChannelPuts[0].provider_mode, 'telnyx')

    // Stage 2 (1): CRM Outbox credentials + routing policy + per-template overrides + reload persistence
    await page.click('[data-testid="comms-sms-mode-option-crm_gateway"]')
    await page.waitForSelector('[data-testid="comms-crm-connection-section"]')
    await page.waitForSelector('[data-testid="comms-routing-policy-section"]')
    // Verify pre-existing bearer token masked badge is shown and blank keeps it
    const crmBearerMask = await page.textContent('[data-testid="comms-crm-bearer-token-masked"]')
    assert.match(crmBearerMask || '', /••••bt88/)

    await page.fill('[data-testid="comms-crm-api-base-url-input"]', 'https://crm.365d4u.com')
    await page.fill('[data-testid="comms-crm-token-url-input"]', 'https://crm.365d4u.com/auth/token')
    await page.fill('[data-testid="comms-crm-client-id-input"]', 'medusa_web_client')
    await page.fill('[data-testid="comms-crm-client-secret-input"]', 'crm_secret_abcd1234')
    await page.fill('[data-testid="comms-crm-webhook-secret-input"]', 'crm_status_wxyz5678')

    // Global default -> Zernio + account ID + enable failover (auto backup Telnyx + account ID)
    await page.click('[data-testid="comms-routing-default-zernio"]')
    await page.fill('[data-testid="comms-routing-default-account-input"]', 'acc_zernio_main')
    await page.click('[data-testid="comms-routing-fallback-switch"]')
    await page.waitForSelector('[data-testid="comms-routing-fallback-fields"]')
    const fbProviderText = await page.textContent('[data-testid="comms-routing-fallback-provider"]')
    assert.match(fbProviderText || '', /Telnyx/)
    await page.fill('[data-testid="comms-routing-fallback-account-input"]', 'acc_telnyx_backup')

    // Per-template override: sms_order_shipped -> Telnyx + account + No Failover
    await page.click('[data-testid="comms-routing-template-select-sms_order_shipped"]')
    await page.getByRole('option', { name: /Telnyx/ }).click()
    await page.waitForSelector('[data-testid="comms-routing-template-detail-sms_order_shipped"]')
    await page.fill(
      '[data-testid="comms-routing-template-account-sms_order_shipped"]',
      'acc_telnyx_ship'
    )
    await page.click('[data-testid="comms-routing-template-fallback-sms_order_shipped"]')
    await page.getByRole('option', { name: /不启用回退|No Failover/ }).click()

    await page.click('[data-testid="comms-save-sms-channel-btn"]')
    await page.waitForFunction(() => {
      const card = document.querySelector('[data-testid="comms-sms-channel-card"]')
      return card?.textContent?.includes('v4')
    })

    const crmPut = mock.captured.smsChannelPuts[1]
    assert.equal(crmPut.provider_mode, 'crm_gateway')
    assert.equal(crmPut.crm_api_base_url, 'https://crm.365d4u.com')
    assert.equal(crmPut.crm_token_url, 'https://crm.365d4u.com/auth/token')
    assert.equal(crmPut.crm_client_id, 'medusa_web_client')
    assert.equal(crmPut.crm_client_secret, 'crm_secret_abcd1234')
    assert.equal(crmPut.crm_webhook_secret, 'crm_status_wxyz5678')
    assert.equal('crm_bearer_token' in crmPut, false)
    assert.deepEqual(crmPut.routing_policy, {
      default_provider: 'zernio',
      default_channel_account_id: 'acc_zernio_main',
      fallback_provider: 'telnyx',
      fallback_channel_account_id: 'acc_telnyx_backup',
      template_overrides: {
        sms_order_shipped: {
          provider: 'telnyx',
          channel_account_id: 'acc_telnyx_ship',
          fallback_provider: null,
        },
      },
    })

    // Verify masked badges updated & reload verifies full persistence/echo
    await page.reload({ waitUntil: 'networkidle' })
    await page.click('[data-testid="comms-tab-channels"]')
    await page.waitForSelector('[data-testid="comms-crm-client-secret-masked"]')
    assert.match(
      (await page.textContent('[data-testid="comms-crm-client-secret-masked"]')) || '',
      /••••1234/
    )
    assert.match(
      (await page.textContent('[data-testid="comms-crm-webhook-secret-masked"]')) || '',
      /••••5678/
    )
    assert.equal(
      await page.inputValue('[data-testid="comms-routing-template-account-sms_order_shipped"]'),
      'acc_telnyx_ship'
    )

    // Verify zero backdrop-blur & zero engineering jargon in rendered CRM UI
    const uiGuardCheck = await page.evaluate(() => {
      const root = document.querySelector('[data-testid="comms-sms-channel-card"]')
      const text = root?.textContent || ''
      const hasForbiddenJargon = /\b(?:OAuth2|HMAC|Webhook Secret|Ed25519|JSONB|AES-256|Graphile)\b/i.test(
        text
      )
      const nodes = root ? Array.from(root.querySelectorAll('*')) : []
      const hasBackdropBlur = nodes.some(el => {
        const style = window.getComputedStyle(el)
        return (
          style.backdropFilter &&
          style.backdropFilter !== 'none' &&
          /blur/i.test(style.backdropFilter)
        )
      })
      return { hasForbiddenJargon, hasBackdropBlur }
    })
    assert.equal(uiGuardCheck.hasForbiddenJargon, false)
    assert.equal(uiGuardCheck.hasBackdropBlur, false)

    // Stage 2 (3): Test Send modal with provider_override ('telnyx' and 'zernio') in crm_gateway mode
    await page.click('[data-testid="comms-channel-test-sms-btn"]')
    await page.waitForSelector('[data-testid="comms-test-send-dialog"]')
    await page.fill('[data-testid="comms-test-recipient-input"]', '4155550199')

    await page.click('[data-testid="comms-test-provider-override-select"]')
    await page.click('[data-testid="comms-test-provider-option-telnyx"]')
    await page.click('[data-testid="comms-test-send-submit"]')
    await page.waitForSelector('[data-testid="comms-test-send-channel-hit"]')
    assert.equal(mock.captured.testSends.at(-1)?.provider_override, 'telnyx')
    assert.match(
      (await page.textContent('[data-testid="comms-test-send-channel-hit"]')) || '',
      /Telnyx/
    )
    assert.match(
      (await page.textContent('[data-testid="comms-test-send-mode-badge"]')) || '',
      /模拟测试|Simulated/
    )

    await page.click('[data-testid="comms-test-provider-override-select"]')
    await page.click('[data-testid="comms-test-provider-option-zernio"]')
    await page.click('[data-testid="comms-test-send-submit"]')
    await page.waitForFunction(() => {
      const el = document.querySelector('[data-testid="comms-test-send-channel-hit"]')
      return Boolean(el?.textContent?.includes('Zernio'))
    })
    assert.equal(mock.captured.testSends.at(-1)?.provider_override, 'zernio')
    await page.keyboard.press('Escape')

    // Stage 2 (2): Zernio direct mode config + masked key + explicit clear
    await page.click('[data-testid="comms-sms-mode-option-zernio"]')
    await page.waitForSelector('[data-testid="comms-zernio-connection-section"]')
    assert.equal(
      await page.inputValue('[data-testid="comms-zernio-api-base-url-input"]'),
      'https://api.zernio.com'
    )
    await page.fill('[data-testid="comms-zernio-account-id-input"]', 'acc_zernio_direct_9')
    await page.fill('[data-testid="comms-zernio-api-key-input"]', 'zernio_live_key_7788')
    await page.click('[data-testid="comms-save-sms-channel-btn"]')
    await page.waitForFunction(() => {
      const card = document.querySelector('[data-testid="comms-sms-channel-card"]')
      return card?.textContent?.includes('v5')
    })
    assert.equal(mock.captured.smsChannelPuts.at(-1)?.provider_mode, 'zernio')
    assert.equal(mock.captured.smsChannelPuts.at(-1)?.zernio_account_id, 'acc_zernio_direct_9')
    assert.equal(mock.captured.smsChannelPuts.at(-1)?.zernio_api_key, 'zernio_live_key_7788')
    await page.waitForSelector('[data-testid="comms-zernio-api-key-masked"]')
    assert.match(
      (await page.textContent('[data-testid="comms-zernio-api-key-masked"]')) || '',
      /••••7788/
    )

    // Explicit clear Zernio API key sends null
    await page.click('[data-testid="comms-zernio-clear-api-key-btn"]')
    await page.click('[data-testid="comms-save-sms-channel-btn"]')
    await page.waitForFunction(() => {
      const card = document.querySelector('[data-testid="comms-sms-channel-card"]')
      return card?.textContent?.includes('v6')
    })
    assert.equal(mock.captured.smsChannelPuts.at(-1)?.zernio_api_key, null)

    // Switch back to crm_gateway so read-only user below inspects CRM routing policy in read-only mode
    await page.click('[data-testid="comms-sms-mode-option-crm_gateway"]')
    await page.click('[data-testid="comms-save-sms-channel-btn"]')
    await page.waitForFunction(() => {
      const card = document.querySelector('[data-testid="comms-sms-channel-card"]')
      return card?.textContent?.includes('v7')
    })

    // Tab 3: Delivery Logs route badges + filter + Retry + SMS Opt-Out list (STOP protected vs manual block add/remove)
    await page.click('[data-testid="comms-tab-logs"]')
    await page.waitForSelector('[data-testid="comms-logs-table"]')

    // Verify CRM failover log row displays minimal gray route & fallback pills
    await page.waitForSelector(
      '[data-testid="comms-log-route-66666666-6666-4666-8666-666666666666"]'
    )
    assert.match(
      (await page.textContent(
        '[data-testid="comms-log-route-66666666-6666-4666-8666-666666666666"]'
      )) || '',
      /Zernio/
    )
    await page.waitForSelector(
      '[data-testid="comms-log-fallback-66666666-6666-4666-8666-666666666666"]'
    )

    // Filter logs by order number 200101 and click Resend on retryable failed SMS
    await page.fill('[data-testid="comms-logs-search-input"]', '200101')
    await page.click('[data-testid="comms-logs-search-btn"]')
    await page.waitForSelector(
      '[data-testid="comms-log-retry-11111111-1111-4111-8111-111111111111"]'
    )
    await page.click('[data-testid="comms-log-retry-11111111-1111-4111-8111-111111111111"]')
    await page.waitForSelector(
      '[data-testid="comms-log-retry-11111111-1111-4111-8111-111111111111"]',
      { state: 'detached' }
    )
    assert.deepEqual(mock.captured.retriedIds, ['11111111-1111-4111-8111-111111111111'])

    // Verify STOP opt-out is compliance protected (no remove button, explicit START notice)
    await page.waitForSelector('[data-testid="comms-suppression-protected-+14155550111"]')
    assert.equal(
      await page.locator('[data-testid="comms-suppression-remove-+14155550111"]').count(),
      0
    )

    // Add a manual block and then remove it
    await page.click('[data-testid="comms-add-suppression-btn"]')
    await page.waitForSelector('[data-testid="comms-add-suppression-dialog"]')
    await page.fill('[data-testid="comms-block-phone-input"]', '4155550188')
    await page.fill('[data-testid="comms-block-note-input"]', 'Manual E2E block')
    await page.click('[data-testid="comms-block-submit-btn"]')
    await page.waitForSelector('[data-testid="comms-suppression-row-+14155550188"]')

    await page.click('[data-testid="comms-suppression-remove-+14155550188"]')
    await page.waitForSelector('[data-testid="comms-suppression-row-+14155550188"]', {
      state: 'detached',
    })
    assert.deepEqual(mock.captured.deletedSuppressions, ['+14155550188'])
    assert.deepEqual(pageErrors, [])

    await mgrContext.close()

    // =========================================================================
    // 2. Read-Only (`email-log` only) flow: browse & preview with ZERO 403s
    // =========================================================================
    const viewerContext = await browser.newContext({ viewport: { width: 1280, height: 800 } })
    const viewerPage = await viewerContext.newPage()
    const viewerConsoleErrors: string[] = []
    const viewerPageErrors: string[] = []
    viewerPage.on('console', msg => {
      if (msg.type() === 'error') viewerConsoleErrors.push(msg.text())
    })
    viewerPage.on('pageerror', err => viewerPageErrors.push(err.message))
    await loginAs(viewerPage, baseUrl, 'viewer@365d4u.com')
    await viewerPage.goto(`${baseUrl}/`, { waitUntil: 'networkidle' })

    await viewerPage.click('[data-testid="nav-settings"]')
    await viewerPage.waitForURL(url => url.pathname.endsWith('/settings/comms'))
    await viewerPage.waitForSelector('[data-testid="comms-readonly-badge"]')
    await viewerPage.waitForSelector('[data-testid="comms-email-preview-iframe"]')

    // All write buttons hidden / disabled in Tab 1
    assert.equal(await viewerPage.locator('[data-testid="comms-template-save-btn"]').count(), 0)
    assert.equal(await viewerPage.locator('[data-testid="comms-template-reset-btn"]').count(), 0)
    assert.equal(await viewerPage.locator('[data-testid="comms-open-test-send-btn"]').count(), 0)
    assert.equal(await viewerPage.isDisabled('[data-testid="comms-template-enabled-switch"]'), true)

    // Switch to SMS template in read-only mode
    await viewerPage.click('[data-testid="comms-filter-sms"]')
    await viewerPage.waitForSelector('[data-testid="comms-sms-bubble-preview"]')

    // Tab 2 read-only: CRM routing policy visible, no save/clear/test-send buttons, switches disabled
    await viewerPage.click('[data-testid="comms-tab-channels"]')
    await viewerPage.waitForSelector('[data-testid="comms-internal-recipients-card"]')
    await viewerPage.waitForSelector('[data-testid="comms-crm-connection-section"]')
    await viewerPage.waitForSelector('[data-testid="comms-routing-policy-section"]')
    assert.equal(await viewerPage.locator('[data-testid="comms-save-recipients-btn"]').count(), 0)
    assert.equal(await viewerPage.locator('[data-testid="comms-save-sms-channel-btn"]').count(), 0)
    assert.equal(await viewerPage.locator('[data-testid="comms-channel-test-sms-btn"]').count(), 0)
    assert.equal(
      await viewerPage.locator('[data-testid="comms-crm-clear-client-secret-btn"]').count(),
      0
    )
    assert.equal(
      await viewerPage.locator('[data-testid="comms-crm-clear-bearer-token-btn"]').count(),
      0
    )
    assert.equal(
      await viewerPage.locator('[data-testid="comms-crm-clear-webhook-secret-btn"]').count(),
      0
    )
    assert.equal(
      await viewerPage.isDisabled('[data-testid="comms-routing-fallback-switch"]'),
      true
    )

    // Tab 3 read-only: logs & suppressions visible, no retry / add / remove buttons
    await viewerPage.click('[data-testid="comms-tab-logs"]')
    await viewerPage.waitForSelector('[data-testid="comms-logs-table"]')
    await viewerPage.waitForSelector('[data-testid="comms-suppressions-table"]')
    assert.equal(await viewerPage.locator('[data-testid^="comms-log-retry-"]').count(), 0)
    assert.equal(await viewerPage.locator('[data-testid="comms-add-suppression-btn"]').count(), 0)
    assert.equal(await viewerPage.locator('[data-testid^="comms-suppression-remove-"]').count(), 0)

    assert.equal(mock.captured.previewCallsByViewer, 0)
    assert.deepEqual(mock.captured.forbiddenOrUnexpectedStatuses, [])
    assert.deepEqual(viewerConsoleErrors, [])
    assert.deepEqual(viewerPageErrors, [])
    await viewerContext.close()

    // =========================================================================
    // 3. Unauthorized (`orders` only) user sees forbidden card with zero comms calls
    // =========================================================================
    const ordersContext = await browser.newContext({ viewport: { width: 1280, height: 800 } })
    const ordersPage = await ordersContext.newPage()
    await loginAs(ordersPage, baseUrl, 'orders@365d4u.com')
    await ordersPage.goto(`${baseUrl}/`, { waitUntil: 'networkidle' })
    assert.equal(await ordersPage.locator('[data-testid="nav-settings"]').count(), 0)
    await ordersPage.goto(`${baseUrl}/settings/comms`, { waitUntil: 'networkidle' })
    await ordersPage.waitForSelector('[data-testid="comms-forbidden-card"]')
    assert.deepEqual(mock.captured.forbiddenOrUnexpectedStatuses, [])
    await ordersContext.close()
  } finally {
    await browser.close()
    if (adminProc && !adminProc.killed) {
      adminProc.kill('SIGTERM')
    }
    await new Promise<void>(resolve => mock.server.close(() => resolve()))
  }
})
