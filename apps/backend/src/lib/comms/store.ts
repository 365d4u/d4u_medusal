import type { Pool, PoolClient } from 'pg'
import {
  CommsChannel,
  CommsTemplate,
  CommsTemplateWrite,
  CommsVersion,
  InternalRecipients,
  InternalRecipientsWrite,
  SmsChannelConfig,
  SmsChannelRead,
  SmsChannelWrite,
  RecipientScene,
} from '../../shared/contracts/comms'
import { managementAudit } from '../content-record-store'
import { websiteTransaction } from '../../worker/enqueue'
import { openTracking, sealTracking } from '../tracking/envelope'
import { CommsError, defaultTemplate, registry, validateTemplate } from './registry'

type Db = Pool | PoolClient
const context = 'comms/sms_channel/v1'
const metadata = (row: any) => ({
  version: row?.version ?? 0,
  updated_at: row?.updated_at?.toISOString() ?? null,
  updated_by: row?.updated_by ?? null,
})
const defaults = () => InternalRecipients.parse(Object.fromEntries(RecipientScene.options.map((k) => [k, {}])))
async function config(db: Db, key: string) {
  return (await db.query('SELECT * FROM d4u_comms_channel_config WHERE config_key=$1', [key])).rows[0]
}
const secretNames = [
  'api_key',
  'webhook_secret',
  'crm_client_secret',
  'crm_bearer_token',
  'crm_webhook_secret',
  'zernio_api_key',
] as const
type SmsSecrets = Partial<Record<(typeof secretNames)[number], string>>
function secrets(row: any): SmsSecrets {
  return row?.encrypted_secrets ? openTracking(context, row.encrypted_secrets) : {}
}
export async function smsRuntime(db: Db): Promise<SmsChannelConfig & SmsSecrets> {
  const row = await config(db, 'sms_channel')
  return { ...SmsChannelConfig.parse(row?.config_json ?? {}), ...secrets(row) }
}
function publicSms(row: any) {
  const keys = secrets(row)
  const masks = Object.fromEntries(
    secretNames.flatMap((name) => {
      const value = keys[name]
      return [
        ['has_' + name, !!value],
        ...(name === 'webhook_secret' ? [] : [[name + '_masked', value ? '••••' + value.slice(-4) : null]]),
      ]
    }),
  )
  return SmsChannelRead.parse({
    ...row?.config_json,
    ...metadata(row),
    ...masks,
  })
}
export async function readRecipients(db: Db) {
  const row = await config(db, 'internal_recipients')
  return { ...InternalRecipients.parse(row?.config_json ?? defaults()), ...metadata(row) }
}
export async function readChannels(db: Db) {
  return { sms_channel: publicSms(await config(db, 'sms_channel')), internal_recipients: await readRecipients(db) }
}
async function locked(tx: PoolClient, key: string) {
  await tx.query('SELECT pg_advisory_xact_lock(hashtext($1))', ['comms:' + key])
}
function checkVersion(version: number, row: any) {
  if (version !== (row?.version ?? 0)) throw new CommsError('version_conflict', 409)
}
export async function writeChannel(db: Pool, key: string, body: unknown, actor: string) {
  if (key !== 'sms_channel' && key !== 'internal_recipients') throw new CommsError('unknown_config', 404)
  return websiteTransaction(db, async (tx) => {
    await locked(tx, key)
    const old = await config(tx, key)
    let settings: SmsChannelConfig | InternalRecipients
    let encrypted: string | null = null
    const changed: string[] = []
    if (key === 'sms_channel') {
      const { version, ...value } = SmsChannelWrite.parse(body)
      checkVersion(version, old)
      const keys = secrets(old)
      for (const name of secretNames) {
        const v = value[name]
        delete value[name]
        if (v === undefined) continue
        changed.push(name)
        if (v === null) delete keys[name]
        else keys[name] = v
      }
      // Older Phase 1 editors omit the new routing and gateway fields on PUT.
      const previous = old?.config_json
      for (const name of [
        'crm_api_base_url',
        'crm_token_url',
        'crm_client_id',
        'zernio_api_base_url',
        'zernio_account_id',
        'routing_policy',
      ] as const) {
        if (previous?.[name] !== undefined && !Object.hasOwn(body as object, name))
          Object.assign(value, { [name]: previous[name] })
      }
      settings = SmsChannelConfig.parse(value)
      if (Object.keys(keys).length) encrypted = sealTracking(context, keys)
    } else {
      const { version, ...value } = InternalRecipientsWrite.parse(body)
      checkVersion(version, old)
      settings = value
    }
    const {
      rows: [row],
    } = await tx.query(
      `INSERT INTO d4u_comms_channel_config(config_key,config_json,encrypted_secrets,updated_by)
   VALUES($1,$2,$3,$4) ON CONFLICT(config_key) DO UPDATE SET config_json=excluded.config_json,
   encrypted_secrets=excluded.encrypted_secrets,version=d4u_comms_channel_config.version+1,updated_by=$4,updated_at=now() RETURNING *`,
      [key, JSON.stringify(settings), encrypted, actor],
    )
    await managementAudit(tx, actor, 'comms:' + key, metadata(old), { ...metadata(row), changed_secrets: changed })
    return key === 'sms_channel' ? publicSms(row) : readRecipients(tx)
  })
}

function resolve(base: CommsTemplate, row: any, legacy: any): CommsTemplate {
  const saved = legacy?.find((t: any) => t.id === base.template_key)
  const edit = row?.is_customized
    ? {
        enabled: row.enabled,
        subject: row.subject,
        body_html: row.body_html,
        body_text: row.body_text,
        use_brand_layout: row.use_brand_layout,
      }
    : saved
      ? { subject: saved.subject, body_html: saved.html, use_brand_layout: false }
      : {}
  return { ...base, ...metadata(row), ...edit, is_customized: !!(row?.is_customized || saved) }
}
async function legacyTemplates(db: Db) {
  return (
    await db.query(
      "SELECT payload FROM d4u_content_record WHERE key='settings:email-templates' AND deleted_at IS NULL",
    )
  ).rows[0]?.payload?.templates
}
export async function listTemplates(db: Db) {
  const { rows } = await db.query('SELECT * FROM d4u_comms_template')
  const saved = await legacyTemplates(db)
  return registry.map((t) =>
    resolve(
      t,
      rows.find((r) => r.channel === t.channel && r.template_key === t.template_key),
      t.channel === 'email' ? saved : null,
    ),
  )
}
export async function templateRow(db: Db, channel: CommsChannel, key: string) {
  return (await db.query('SELECT * FROM d4u_comms_template WHERE channel=$1 AND template_key=$2', [channel, key]))
    .rows[0]
}
export async function readTemplate(db: Db, channel: CommsChannel, key: string) {
  const base = defaultTemplate(channel, key)
  const row = await templateRow(db, channel, key)
  return resolve(base, row, channel === 'email' && !row?.is_customized ? await legacyTemplates(db) : null)
}
export async function writeTemplate(
  db: Pool,
  channel: CommsChannel,
  key: string,
  body: unknown,
  actor: string,
  reset = false,
) {
  const base = defaultTemplate(channel, key)
  const { version } = reset ? CommsVersion.parse(body) : CommsTemplateWrite.parse(body)
  const t = reset ? base : validateTemplate({ ...base, ...CommsTemplateWrite.parse(body) })
  return websiteTransaction(db, async (tx) => {
    await locked(tx, channel + ':' + key)
    const old = await templateRow(tx, channel, key)
    checkVersion(version, old)
    await tx.query(
      `INSERT INTO d4u_comms_template(channel,template_key,enabled,subject,body_html,body_text,use_brand_layout,updated_by,is_customized)
   VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9) ON CONFLICT(channel,template_key) DO UPDATE SET enabled=$3,subject=$4,body_html=$5,
   body_text=$6,use_brand_layout=$7,updated_by=$8,is_customized=$9,updated_at=now(),version=d4u_comms_template.version+1`,
      [channel, key, t.enabled, t.subject, t.body_html, t.body_text, t.use_brand_layout, actor, !reset],
    )
    await managementAudit(tx, actor, 'comms:' + channel + ':' + key, metadata(old), {
      version: version + 1,
      reset,
      enabled: t.enabled,
    })
    return readTemplate(tx, channel, key)
  })
}

export async function suppress(
  db: Db,
  phone: string,
  reason: 'stop' | 'carrier_opt_out' | 'admin_block',
  source: string,
  note?: string | null,
) {
  const { rows } = await db.query(
    `INSERT INTO d4u_comms_sms_suppression(phone_e164,reason,source,note) VALUES($1,$2,$3,$4)
  ON CONFLICT(phone_e164) DO UPDATE SET reason=$2,source=$3,note=$4,updated_at=now()
  WHERE d4u_comms_sms_suppression.reason=$2 OR
  (d4u_comms_sms_suppression.reason='carrier_opt_out' AND $2='stop') RETURNING *`,
    [phone, reason, source, note],
  )
  if (!rows.length && reason === 'admin_block') throw new CommsError('carrier_opt_out_protected', 409)
  return rows[0]
}
export async function unblock(db: Db, phone: string) {
  const { rows } = await db.query(
    "DELETE FROM d4u_comms_sms_suppression WHERE phone_e164=$1 AND reason='admin_block' RETURNING phone_e164",
    [phone],
  )
  if (!rows.length) throw new CommsError('admin_block_required', 409)
  return rows[0]
}
