import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { EventEmitter, once } from 'node:events'
import http from 'node:http'
import net, { type AddressInfo } from 'node:net'
import { resolve } from 'node:path'
import { test, type TestContext } from 'node:test'
import express from 'express'
import nodemailer from 'nodemailer'
import { Client } from 'pg'
import { PGlite } from '@electric-sql/pglite'
import { asValue } from '@medusajs/framework/awilix'
import { configManager } from '@medusajs/framework/config'
import { createMedusaContainer, GracefulShutdownServer, Modules } from '@medusajs/framework/utils'
import loadApi from '@medusajs/medusa/loaders/api'
import { accountMailer, resetAccountEmailTransporterForTests } from '../src/adapters/account-email'
import {
  activeSseCount,
  closeRedisClient,
  inFlightRequestCount,
  isShuttingDown,
  registerShutdownHook,
  registerSseConnection,
  resetGracefulShutdownForTests,
  trackInFlightRequest,
  triggerGracefulShutdown,
} from '../src/lib/graceful-shutdown'
import { subscribeToInvoicePayment } from '../src/lib/invoice-payment-events'
import { GET as sseGet } from '../src/api/store/invoices/[number]/events/route'
import { invoiceUnifiedToken } from '../src/lib/invoices'
import { eventSchemaV8 } from '../src/modules/customization/schema-events-v8'
import { database } from '../src/modules/payment-shared/security'

class FakeResponse extends EventEmitter {
  destroyed = false
  writableEnded = false
  writableFinished = false
  ended = 0

  end() {
    if (this.writableEnded) return this
    this.ended++
    this.writableEnded = true
    this.writableFinished = true
    this.emit('finish')
    this.emit('close')
    return this
  }
}

function setEnv(t: TestContext, key: string, value?: string) {
  const previous = process.env[key]
  if (value === undefined) delete process.env[key]
  else process.env[key] = value
  t.after(() => {
    if (previous === undefined) delete process.env[key]
    else process.env[key] = previous
  })
}

test('graceful shutdown is idempotent, closes SSE/listeners first, drains in-flight HTTP, then closes resources', async t => {
  resetGracefulShutdownForTests()
  t.after(resetGracefulShutdownForTests)

  const timeline: string[] = []
  const sseRes = new FakeResponse()
  let heartbeatCleared = false
  const heartbeat = setInterval(() => {}, 15_000)
  t.after(() => clearInterval(heartbeat))

  // Simulate root middleware tracking both a normal HTTP request and an SSE request.
  const httpRes = new FakeResponse()
  trackInFlightRequest(httpRes)
  trackInFlightRequest(sseRes)
  assert.equal(inFlightRequestCount(), 2)

  // Promoting sseRes to an SSE stream removes it from the normal HTTP drain set.
  registerSseConnection(sseRes, () => {
    clearInterval(heartbeat)
    heartbeatCleared = true
    timeline.push('sse:cleanup')
  })
  assert.equal(activeSseCount(), 1)
  assert.equal(inFlightRequestCount(), 1)

  let listenerRuns = 0
  let poolRuns = 0
  registerShutdownHook('pg-listen', async () => {
    listenerRuns++
    timeline.push('listener:closed')
  }, { phase: 'listeners' })
  registerShutdownHook('pg-pool', async () => {
    poolRuns++
    timeline.push('resource:pg-pool-ended')
  }, { phase: 'resources' })
  registerShutdownHook('redis', async () => {
    timeline.push('resource:redis-closed')
  }, { phase: 'resources' })

  const first = triggerGracefulShutdown('SIGTERM', {
    drainTimeoutMs: 2000,
    hookTimeoutMs: 1000,
    hardTimeoutMs: 0,
    exitOnComplete: false,
  })
  const second = triggerGracefulShutdown('SIGINT', {
    drainTimeoutMs: 2000,
    hookTimeoutMs: 1000,
    hardTimeoutMs: 0,
    exitOnComplete: false,
  })
  assert.equal(first, second)
  assert.equal(isShuttingDown(), true)

  // Phase 1 completes immediately without waiting for the in-flight HTTP request.
  await new Promise(resolve => setTimeout(resolve, 25))
  assert.equal(sseRes.ended, 1)
  assert.equal(heartbeatCleared, true)
  assert.equal(activeSseCount(), 0)
  assert.equal(listenerRuns, 1)
  // Critical protection: DB pools MUST NOT close while the in-flight HTTP request is active.
  assert.equal(poolRuns, 0)
  assert.deepEqual(timeline, ['sse:cleanup', 'listener:closed'])

  // Complete the in-flight HTTP/payment request; Phase 3 should run immediately afterward.
  timeline.push('http:finished')
  httpRes.end()

  const summary = await first
  assert.equal(summary.signal, 'SIGTERM')
  assert.equal(summary.closedSseCount, 1)
  assert.equal(summary.drainedInFlightCount, 1)
  assert.equal(summary.remainingInFlightCount, 0)
  assert.equal(summary.drainTimedOut, false)
  assert.equal(poolRuns, 1)
  assert.equal(timeline.indexOf('http:finished') < timeline.indexOf('resource:pg-pool-ended'), true)
  assert.deepEqual(summary.results.map(r => r.status), ['fulfilled', 'fulfilled', 'fulfilled'])

  // Any SSE registered after shutdown started is closed immediately.
  const lateSse = new FakeResponse()
  let lateCleaned = false
  registerSseConnection(lateSse, () => { lateCleaned = true })
  assert.equal(lateSse.ended, 1)
  assert.equal(lateCleaned, true)
  assert.equal(activeSseCount(), 0)
})

test('per-hook timeouts and rejections are isolated, and hard deadline guarantees exit', async t => {
  resetGracefulShutdownForTests()
  t.after(resetGracefulShutdownForTests)

  const warnings: string[] = []
  const logger = {
    info() {},
    warn(msg: string) { warnings.push(String(msg)) },
    error() {},
  }

  // Production timers are unref'ed. Model a live host until the hard deadline fires.
  const host = setTimeout(() => {}, 1_000)
  t.after(() => clearTimeout(host))
  registerShutdownHook('fast-hook', async () => {})
  registerShutdownHook('failing-hook', async () => { throw new Error('boom') })
  registerShutdownHook('hanging-hook', () => new Promise<void>(() => {}), { timeoutMs: 60 })

  const exitCodes: number[] = []
  const started = Date.now()
  const summary = await triggerGracefulShutdown('SIGTERM', {
    drainTimeoutMs: 50,
    hookTimeoutMs: 500,
    hardTimeoutMs: 140,
    exitOnComplete: false,
    exit: code => { exitCodes.push(code) },
    logger,
  })
  const elapsed = Date.now() - started

  assert.ok(elapsed < 500, `Expected bounded hook shutdown, got ${elapsed}ms`)
  const byName = new Map(summary.results.map(r => [r.name, r]))
  assert.equal(byName.get('fast-hook')?.status, 'fulfilled')
  assert.equal(byName.get('failing-hook')?.status, 'rejected')
  assert.equal(byName.get('failing-hook')?.error, 'boom')
  assert.equal(byName.get('hanging-hook')?.status, 'timed_out')
  assert.equal(exitCodes.length, 0)

  // Hard fallback deadline fires when the host process (e.g. Medusa) fails to exit.
  await new Promise(resolve => setTimeout(resolve, 160))
  assert.deepEqual(exitCodes, [0])
  assert.ok(warnings.some(w => w.includes('Hard shutdown deadline')))
})

test('PG LISTEN, payment-shared pg.Pool, account SMTP pool and Redis helper all release cleanly on shutdown', async t => {
  resetGracefulShutdownForTests()
  resetAccountEmailTransporterForTests()
  t.after(() => {
    resetAccountEmailTransporterForTests()
    resetGracefulShutdownForTests()
  })

  // 1) PG LISTEN disconnects when last subscriber leaves AND on shutdown.
  let clientEnds = 0
  t.mock.method(Client.prototype, 'connect', async () => {})
  t.mock.method(Client.prototype, 'query', async () => ({}))
  t.mock.method(Client.prototype, 'end', async () => { clientEnds++ })

  const unsub1 = await subscribeToInvoicePayment('postgres://shutdown-test', 'pc_1', {
    changed() {},
    disconnected() {},
  })
  unsub1()
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(clientEnds, 1, 'Last unsubscribe should close idle PG LISTEN client')

  let disconnectedEvents = 0
  await subscribeToInvoicePayment('postgres://shutdown-test', 'pc_2', {
    changed() {},
    disconnected() { disconnectedEvents++ },
  })

  // 2) payment-shared database() pool closes via shutdown hook.
  const pool = database('postgres://shutdown-pool-test')
  let poolEndCalls = 0
  t.mock.method(pool, 'end', async () => { poolEndCalls++ })

  // 3) account-email SMTP transporter closes via shutdown hook.
  setEnv(t, 'PAID_SMTP_HOST', 'smtp.invalid')
  setEnv(t, 'PAID_SMTP_PORT', '465')
  setEnv(t, 'PAID_SMTP_SECURE', 'true')
  setEnv(t, 'PAID_SMTP_USER', 'test')
  setEnv(t, 'PAID_SMTP_PASSWORD', 'test')
  setEnv(t, 'PAID_SMTP_FROM', 'sender@example.test')
  let smtpCloses = 0
  t.mock.method(nodemailer, 'createTransport', () => ({
    use() {},
    async sendMail() { return { accepted: ['user@example.test'] } },
    close() { smtpCloses++ },
  }))
  await accountMailer()('user@example.test', 'login', '123456', new AbortController().signal, Date.now() + 5000)
  assert.equal(smtpCloses, 0)

  // 4) closeRedisClient quits ready clients and disconnects non-ready clients immediately.
  const redisOps: string[] = []
  await closeRedisClient({
    status: 'ready',
    async quit() { redisOps.push('ready:quit') },
    disconnect(reconnect) { redisOps.push(`ready:disconnect:${String(reconnect)}`) },
  })
  await closeRedisClient({
    status: 'reconnecting',
    async quit() { redisOps.push('bad:quit') },
    disconnect(reconnect) { redisOps.push(`reconnecting:disconnect:${String(reconnect)}`) },
  })
  assert.deepEqual(redisOps, ['ready:quit', 'ready:disconnect:false', 'reconnecting:disconnect:false'])

  const summary = await triggerGracefulShutdown('SIGTERM', {
    drainTimeoutMs: 500,
    hookTimeoutMs: 1000,
    hardTimeoutMs: 0,
    exitOnComplete: false,
  })
  assert.equal(disconnectedEvents, 1)
  assert.equal(clientEnds, 2)
  assert.equal(poolEndCalls, 1)
  assert.equal(smtpCloses, 1)
  assert.ok(summary.results.every(r => r.status === 'fulfilled'))

  // New PG LISTEN subscriptions fail fast while shutting down.
  await assert.rejects(
    subscribeToInvoicePayment('postgres://shutdown-test', 'pc_3', { changed() {}, disconnected() {} }),
    /closed/i,
  )
})

test('invoice SSE route unblocks Medusa GracefulShutdownServer (timeout=0) and rejects new SSE with 503', async t => {
  resetGracefulShutdownForTests()
  const env = { ...process.env }
  const url = 'postgres://invoice-sse-shutdown-fixture'
  Object.assign(process.env, { DATABASE_URL: url, PAYPAL_ENABLED: 'true', OCEAN_ENABLED: 'true', OCEAN_LIMIT_ENABLED: 'false' })
  const db = new PGlite()
  const pool = database(url)
  t.after(async () => {
    resetGracefulShutdownForTests()
    for (const name of Object.keys(process.env)) if (!(name in env)) delete process.env[name]
    Object.assign(process.env, env)
    await db.close()
    await pool.end().catch(() => {})
  })
  t.mock.method(pool, 'query', db.query.bind(db))
  t.mock.method(Client.prototype, 'connect', async () => {})
  t.mock.method(Client.prototype, 'query', async () => ({}))
  t.mock.method(Client.prototype, 'end', async () => {})

  for (const sql of eventSchemaV8.filter(s => s.startsWith('CREATE'))) await db.exec(sql)
  await db.exec(`
    CREATE TABLE d4u_content_record(key text PRIMARY KEY, payload jsonb, deleted_at timestamptz, updated_at timestamptz);
    CREATE TABLE d4u_invoice_audit(invoice_number text, source text, operation text, actor text, after_value jsonb);
    CREATE TABLE "order"(id text,metadata jsonb,deleted_at timestamptz);
    CREATE TABLE payment_collection(id text,deleted_at timestamptz);
    CREATE TABLE payment_session(id text,provider_id text,payment_collection_id text,deleted_at timestamptz);
    INSERT INTO payment_collection VALUES ('pc_sse');
    CREATE TABLE d4u_custom_order(medusa_order_id text);
    CREATE TABLE d4u_order_action(order_id text,business_env text,state text,action text,result jsonb);
    CREATE TABLE d4u_payment_gateway_evidence(business_env text,target_type text,target_ref text,allocation_status text,session_id text);
  `)
  const record = {
    display_id: 200099,
    order_id: 'order_sse',
    token: 'c'.repeat(64),
    payment_collection_id: 'pc_sse',
    amount: 99,
    currency_code: 'usd',
    created_at: '2026-12-01T00:00:00Z',
  }
  await db.query('INSERT INTO d4u_content_record(key,payload) VALUES ($1,$2)', ['invoice:' + record.display_id, JSON.stringify(record)])
  await db.query('INSERT INTO "order"(id,metadata) VALUES ($1,$2)', [record.order_id, '{}'])

  const config = configManager.loadConfig({
    projectConfig: {
      projectConfig: {
        http: {
          jwtSecret: 'fixture',
          cookieSecret: 'fixture',
          adminCors: 'http://localhost',
          storeCors: 'http://localhost',
          authCors: 'http://localhost',
        },
      },
    },
    baseDir: process.cwd(),
  })
  const scope = createMedusaContainer()
  scope.register('configModule', asValue(config))
  scope.register('logger', asValue({ debug() {}, info() {}, warn() {}, error() {} }))
  scope.register('query', asValue({
    async graph({ entity, filters }) {
      if (entity === 'api_key') return { data: filters.token === 'pk_test' ? [{ token: 'pk_test', sales_channels_link: [] }] : [] }
      return {
        data: [{
          id: record.order_id,
          display_id: record.display_id,
          status: 'pending',
          total: record.amount,
          currency_code: 'usd',
          items: [{ title: 'Deposit', quantity: 1, unit_price: 99 }],
          payment_collections: [{ id: 'pc_sse', captured_amount: 0, payment_sessions: [] }],
        }],
      }
    },
  }))
  scope.register(Modules.LOCKING, asValue({ execute: (_key, run) => run() }))
  scope.register(Modules.ORDER, asValue({ updateOrders() {} }))
  scope.register(Modules.PAYMENT, asValue({ listPaymentSessions: () => [], createPaymentSession: () => ({}) }))

  const app = express()
  app.use((req: any, res, next) => {
    trackInFlightRequest(res)
    req.scope = scope
    next()
  })
  await loadApi({ app, container: scope as any, plugins: [{ resolve: resolve('src'), name: 'app', id: 'app', version: '0.0.1', options: {} }] })

  // Wrap the raw HTTP server with Medusa's exact GracefulShutdownServer (called with timeout=0 like `medusa start`).
  const rawServer = http.createServer(app).listen(0, '127.0.0.1')
  const server = GracefulShutdownServer.create(rawServer)
  await once(rawServer, 'listening')
  const base = 'http://127.0.0.1:' + (rawServer.address() as AddressInfo).port + '/store/invoices/'
  const token = invoiceUnifiedToken(record)

  const stream = await fetch(`${base}${record.display_id}/events`, {
    headers: { 'x-invoice-key': token, 'x-publishable-api-key': 'pk_test' },
  })
  assert.equal(stream.status, 200)
  const reader = stream.body!.getReader()
  const decoder = new TextDecoder()
  let received = ''
  while (!received.includes('"unpaid"')) {
    const chunk = await reader.read()
    assert.equal(chunk.done, false)
    received += decoder.decode(chunk.value)
  }
  assert.equal(activeSseCount(), 1)

  const started = Date.now()
  // Trigger BOTH our graceful shutdown and Medusa's server.shutdown() (timeout=0) just like SIGTERM in `medusa start`.
  const [summary] = await Promise.all([
    triggerGracefulShutdown('SIGTERM', { drainTimeoutMs: 1000, hookTimeoutMs: 1000, hardTimeoutMs: 0, exitOnComplete: false }),
    server.shutdown(),
  ])
  const elapsed = Date.now() - started

  assert.equal(summary.closedSseCount, 1)
  assert.equal(activeSseCount(), 0)
  assert.ok(elapsed < 1500, `Medusa GracefulShutdownServer with active SSE took ${elapsed}ms`)

  // Stream cleanly reached EOF on the client side.
  let eof = false
  for (let i = 0; i < 4; i++) {
    const next = await reader.read()
    if (next.done) { eof = true; break }
  }
  assert.equal(eof, true)

  // A new SSE request after shutdown fails fast with 503 instead of opening a new stream.
  let lateStatus = 0
  let lateEnded = false
  await sseGet({ params: { number: String(record.display_id) }, headers: {} } as any, {
    destroyed: false,
    writableEnded: false,
    status(code: number) { lateStatus = code; return this },
    end() { lateEnded = true },
  } as any)
  assert.equal(lateStatus, 503)
  assert.equal(lateEnded, true)
})

test('real child process with Medusa GracefulShutdownServer + active SSE + PG LISTEN + pg.Pool + in-flight payment exits quickly on SIGTERM', async t => {
  // Spin up a local dummy TCP server to hold real open TCP sockets for PG LISTEN and pg.Pool.
  const openTcpSockets = new Set<net.Socket>()
  const dummyTcp = net.createServer(socket => {
    openTcpSockets.add(socket)
    socket.on('close', () => openTcpSockets.delete(socket))
  })
  dummyTcp.listen(0, '127.0.0.1')
  await once(dummyTcp, 'listening')
  t.after(async () => {
    for (const s of openTcpSockets) s.destroy()
    await new Promise<void>(resolve => dummyTcp.close(() => resolve()))
  })
  const tcpPort = (dummyTcp.address() as AddressInfo).port

  const script = `
    const http = require('node:http');
    const net = require('node:net');
    const { GracefulShutdownServer } = require('@medusajs/framework/utils');
    const {
      installGracefulShutdown,
      registerShutdownHook,
      registerSseConnection,
      trackInFlightRequest,
    } = require('./src/lib/graceful-shutdown');

    installGracefulShutdown({ force: true, drainTimeoutMs: 3000, hookTimeoutMs: 3000, hardTimeoutMs: 8000 });

    // Real open TCP sockets representing PG LISTEN and a pg.Pool connection.
    const pgListenSocket = net.connect(${tcpPort}, '127.0.0.1');
    const pgPoolSocket = net.connect(${tcpPort}, '127.0.0.1');
    let poolClosed = false;

    registerShutdownHook('pg-listen', async () => {
      await new Promise(resolve => {
        if (pgListenSocket.destroyed) return resolve();
        pgListenSocket.once('close', resolve);
        pgListenSocket.end();
      });
    }, { phase: 'listeners' });

    registerShutdownHook('pg-pool', async () => {
      poolClosed = true;
      await new Promise(resolve => {
        if (pgPoolSocket.destroyed) return resolve();
        pgPoolSocket.once('close', resolve);
        pgPoolSocket.end();
      });
    }, { phase: 'resources' });

    const rawServer = http.createServer((req, res) => {
      trackInFlightRequest(res);
      if (req.url === '/sse') {
        res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store' });
        res.write('retry: 3000\\n\\n');
        const heartbeat = setInterval(() => {
          if (!res.destroyed && !res.writableEnded) res.write(': keep-alive\\n\\n');
        }, 15000);
        const unregister = registerSseConnection(res, () => clearInterval(heartbeat));
        res.once('close', () => {
          unregister();
          clearInterval(heartbeat);
        });
        return;
      }
      if (req.url === '/pay') {
        setTimeout(() => {
          if (poolClosed) {
            res.writeHead(500);
            res.end('POOL_CLOSED_TOO_EARLY');
            return;
          }
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ ok: true, poolClosed }));
        }, 250);
        return;
      }
      res.writeHead(404);
      res.end();
    });

    const server = GracefulShutdownServer.create(rawServer.listen(0, '127.0.0.1', () => {
      const addr = rawServer.address();
      process.stdout.write('READY:' + addr.port + '\\n');
    }));

    // Mirrors @medusajs/medusa/dist/commands/start.js exactly: server.shutdown() with timeout=0.
    const medusaGracefulShutdown = () => {
      server.shutdown().then(() => {
        process.exit(0);
      }).catch(() => {
        process.exit(1);
      });
    };
    process.on('SIGTERM', medusaGracefulShutdown);
    process.on('SIGINT', medusaGracefulShutdown);
  `

  const child = spawn(process.execPath, ['--require', 'ts-node/register', '-e', script], {
    cwd: process.cwd(),
    env: { ...process.env, NODE_ENV: 'production', NODE_TEST_CONTEXT: '' },
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  t.after(() => { if (child.exitCode === null) child.kill('SIGKILL') })

  let stdout = ''
  let stderr = ''
  child.stderr.on('data', chunk => { stderr += chunk.toString() })
  const port = await new Promise<number>((resolvePort, reject) => {
    child.stdout.on('data', chunk => {
      stdout += chunk.toString()
      const match = stdout.match(/READY:(\d+)/)
      if (match) resolvePort(Number(match[1]))
    })
    child.once('exit', code => reject(new Error(`Child exited prematurely (${code}): ${stderr}`)))
  })

  // 1) Open an active SSE connection (which previously wedged Medusa's GracefulShutdownServer for 30s -> SIGKILL).
  const sseResponse = await fetch(`http://127.0.0.1:${port}/sse`)
  assert.equal(sseResponse.status, 200)
  const sseReader = sseResponse.body!.getReader()
  const firstChunk = await sseReader.read()
  assert.equal(firstChunk.done, false)

  // 2) Start an in-flight payment request (250ms), then send SIGTERM after 50ms.
  const paymentPromise = fetch(`http://127.0.0.1:${port}/pay`).then(async r => ({
    status: r.status,
    body: await r.text(),
  }))
  await new Promise(resolve => setTimeout(resolve, 50))

  const sigtermSentAt = Date.now()
  child.kill('SIGTERM')

  const [paymentResult, exitInfo] = await Promise.all([
    paymentPromise,
    once(child, 'exit') as Promise<[number | null, NodeJS.Signals | null]>,
  ])
  const exitMs = Date.now() - sigtermSentAt

  assert.equal(paymentResult.status, 200, `In-flight payment failed: ${paymentResult.body}`)
  assert.equal(JSON.parse(paymentResult.body).poolClosed, false)
  assert.equal(exitInfo[0], 0, `Expected exit code 0, got ${exitInfo[0]} (${exitInfo[1]}): ${stderr}`)
  assert.equal(exitInfo[1], null)
  assert.ok(exitMs < 3000, `Expected SIGTERM exit < 3000ms, got ${exitMs}ms`)
  await new Promise(resolve => setTimeout(resolve, 50))
  assert.equal(openTcpSockets.size, 0, 'Both PG LISTEN and pg.Pool TCP sockets must be closed')
  console.log(`[sigterm-benchmark] real server + SSE + PG LISTEN + pg.Pool + in-flight payment exited in ${exitMs}ms (code=0)`)
})

test('real child process hard-deadline fallback guarantees clean exit even if Medusa shutdown hangs', async t => {
  const script = `
    const { installGracefulShutdown } = require('./src/lib/graceful-shutdown');
    installGracefulShutdown({ force: true, drainTimeoutMs: 100, hookTimeoutMs: 100, hardTimeoutMs: 600 });
    // Simulate a stuck Medusa shutdown handler that never resolves and keeps the event loop alive.
    const blocker = setInterval(() => {}, 60_000);
    process.on('SIGTERM', () => {
      void blocker;
      // Intentionally never resolves / never calls process.exit(0).
    });
    process.stdout.write('READY\\n');
  `

  const child = spawn(process.execPath, ['--require', 'ts-node/register', '-e', script], {
    cwd: process.cwd(),
    env: { ...process.env, NODE_ENV: 'production', NODE_TEST_CONTEXT: '' },
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  t.after(() => { if (child.exitCode === null) child.kill('SIGKILL') })

  let stdout = ''
  let stderr = ''
  child.stderr.on('data', chunk => { stderr += chunk.toString() })
  await new Promise<void>((resolveReady, reject) => {
    child.stdout.on('data', chunk => {
      stdout += chunk.toString()
      if (stdout.includes('READY')) resolveReady()
    })
    child.once('exit', code => reject(new Error(`Child exited prematurely (${code}): ${stderr}`)))
  })

  const sentAt = Date.now()
  child.kill('SIGTERM')
  const [code, signal] = await once(child, 'exit') as [number | null, NodeJS.Signals | null]
  const exitMs = Date.now() - sentAt

  assert.equal(code, 0, `Expected fallback exit code 0, got ${code} (${signal}): ${stderr}`)
  assert.equal(signal, null)
  assert.ok(exitMs >= 500 && exitMs < 2000, `Expected fallback exit around 600ms, got ${exitMs}ms`)
  console.log(`[sigterm-benchmark] hung Medusa fallback exited in ${exitMs}ms (code=0)`)
})
