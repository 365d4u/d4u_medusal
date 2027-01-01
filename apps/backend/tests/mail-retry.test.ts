import assert from 'node:assert/strict'
import { test } from 'node:test'
import { randomUUID } from 'node:crypto'
import { database } from '../src/modules/payment-shared/security'
import { deliverBusinessEmail } from '../src/lib/comms/email'
import type { Transporter } from 'nodemailer'
import { sendMail, smtpFailure, smtpLogCode } from '../src/lib/mail-outbox'
import { mailCode, mailRetrySeconds, safeMailLogCode } from '../src/lib/mail-retry'

const recipient = 'private@example.test'
const secret = 'private-password'
async function failure(fields: Record<string, unknown>, bodyRead = false) {
  const transport = {
    use(_stage: string, hook: Function) {
      hook({ message: { processFunc: (fn: Function) => fn({ readableDidRead: bodyRead }) } }, () => {})
    },
    async sendMail() {
      throw Object.assign(new Error(secret), { envelope: { to: recipient }, password: secret, ...fields })
    },
  } as unknown as Transporter
  try {
    await sendMail(transport, {}, recipient)
  } catch (error) {
    const status = smtpFailure(error)
    assert.doesNotMatch(JSON.stringify([status, smtpLogCode(error)]), /private|@|password|"envelope"/i)
    return { status, code: smtpLogCode(error) }
  }
  assert.fail('Expected a failed send')
}

test('only definite transient errors receive four short retries', async () => {
  for (const [fields, expected] of [
    ...['ESOCKET','ECONNRESET','ECONNREFUSED','EPIPE','EAI_AGAIN','ENOTFOUND','SMTP_NOT_SUBMITTED']
      .map(code => [{ code }, 'smtp_connect_jitter'] as const),
    [{ command: 'CONN' }, 'smtp_connect_jitter'],
    ...['ETIMEDOUT','CONNECT_TIMEOUT','SOCKET_TIMEOUT'].map(code => [{code}, 'smtp_connect_timeout'] as const),
    [{code:'ESOCKET',timeoutType:'SOCKET_TIMEOUT',command:'CONN'}, 'smtp_connect_timeout'],
    ...[421,450,451,452].map(responseCode => [
      {code:'EENVELOPE',responseCode,response:recipient,command:'RCPT TO '+recipient}, 'smtp_temp_rejected',
    ] as const),
  ] as const) {
    const { status, code } = await failure(fields)
    assert.equal(status?.state,'rejected')
    assert.equal(code,expected)
    assert.deepEqual([1,2,3,4,5,6].map(n=>mailRetrySeconds(mailCode(status!.smtp_error),n)),
      [15,60,300,900,null,null])
  }
})

test('permanent rejection allows one slow retry, invalid authentication and configuration stop immediately', async () => {
  for (const responseCode of [550,551,552,553,554]) {
    const {code}=await failure({code:'ESOCKET',command:'CONN',responseCode,response:secret})
    assert.equal(code,'smtp_rejected_550')
    assert.deepEqual([1,2,3].map(n=>mailRetrySeconds(code,n)),[3600,null,null])
  }
  for (const fields of [{code:'EAUTH'}, {responseCode:535, response:secret}]) {
    const {code}=await failure(fields)
    assert.equal(code,'smtp_auth_failed')
    assert.equal(mailRetrySeconds(code,1),null)
  }
  assert.equal(mailCode({code:'SMTP_NOT_CONFIGURED'}),'smtp_not_configured')
  assert.equal(mailRetrySeconds('smtp_not_configured',1),null)
  assert.equal(mailCode({code:'EENVELOPE'}),'smtp_rejected_550')
  assert.equal(mailCode({code:'SMTP_RECIPIENT_REJECTED'}),'smtp_rejected_550')
})

test('ambiguous SMTP delivery is never classified as a retryable connection error', async () => {
  for (const fields of [{code:'ESOCKET',command:'CONN'}, {code:'ETIMEDOUT',command:'DATA'},
    {code:'EPIPE',responseCode:421,command:'QUIT'}, {code:'EAUTH'}]) {
    const {code,status}=await failure(fields,true)
    assert.equal(status?.state,'uncertain')
    assert.equal(code,'smtp_unconfirmed')
  }
  const accepted=await failure({code:'ESOCKET',command:'CONN',accepted:[recipient]})
  assert.equal(accepted.status?.state,'uncertain')
  const unknown=await failure({code:recipient,command:'AUTH '+secret,response:secret,responseCode:999})
  assert.equal(unknown.status?.smtp_error.code,'UNKNOWN')
  assert.equal(safeMailLogCode(secret),'smtp_failed')
  assert.equal(safeMailLogCode(recipient),'smtp_failed')
  assert.equal(safeMailLogCode('DELIVERY_FAILED'),'DELIVERY_FAILED')
})

test('group retry requires all recipients to be safe and logs only allowlisted reasons', async t=>{
  const env=process.env
  const url='postgres://'+randomUUID()
  process.env={DATABASE_URL:url,PAID_SMTP_HOST:'smtp.invalid',PAID_SMTP_FROM:'sender@example.test'}
  const pool=database(url)
  t.after(async()=>{ process.env=env; await pool.end() })
  const logs: unknown[]=[]
  t.mock.method(pool,'query',async (sql:string,params:unknown[])=>{
    if (sql.includes('INSERT INTO d4u_comms_delivery_log')) logs.push(params[6])
    if (sql.includes('d4u_comms_channel_config')) return {rows:[{config_json:{
      payment_internal:{test:[recipient,'second@example.test']},invoice_copy:{},payment_hold:{},klarna_alert:{},
    }}]}
    return {rows:[]}
  })
  let second='offline'
  t.mock.method(require('nodemailer'),'createTransport',()=>({
    use(){},close(){},
    async sendMail({to}:{to:string}) {
      if (to!==recipient) {
        if (second==='sent') return {accepted:[to]}
        if (second==='auth') throw {responseCode:535,response:secret}
        if (second==='unknown') throw Error(secret)
      }
      throw {code:'ESOCKET',command:'CONN',envelope:{to},password:secret}
    },
  }))
  const deliver=()=>deliverBusinessEmail({channel:'email',environment:'test'},recipient,
    {subject:'test',html:'test',text:'test',messageId:'local'})
  await assert.rejects(deliver(),e=>smtpLogCode(e)==='smtp_connect_jitter')
  second='auth'
  await assert.rejects(deliver(),e=>smtpLogCode(e)==='smtp_auth_failed')
  second='sent'
  await assert.rejects(deliver(),e=>smtpFailure(e)?.state==='uncertain')
  second='unknown'
  await assert.rejects(deliver(),e=>smtpFailure(e)?.state==='uncertain')
  assert.deepEqual(logs,['smtp_connect_jitter','smtp_connect_jitter','smtp_connect_jitter','smtp_auth_failed',
    'smtp_connect_jitter',null,'smtp_connect_jitter','smtp_unconfirmed'])
})
