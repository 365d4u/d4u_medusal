import type { TrackingDatabase } from '../../modules/tracking/service'
import { parseTrackingPublicConfig, TRACKING_CHANNELS, TRACKING_MODES, trackingObject, TrackingInputError,
  type StoreTrackingPublicConfig, type TrackingChannelKey, type TrackingDeliveryEngine, type TrackingDeliveryMode,
  type TrackingPublicChannels } from '../../shared/contracts'
import { openTracking } from './envelope'
import { productionGates } from './adapter'

type Key = TrackingChannelKey
export type ChannelRow = {
  channel: TrackingChannelKey
  public_config_json: unknown
  delivery_engine: TrackingDeliveryEngine
  mode: TrackingDeliveryMode
  test_event_code: string | null
  version: number
  updated_at: Date
  secret_config_enc?: string | null
}
export type ChannelRows = Partial<Record<Key,ChannelRow>>

export async function channelRows(db:TrackingDatabase, secrets = false):Promise<ChannelRows> {
  // The Store query never selects ciphertext or test codes.
  const {rows} = await db.query<ChannelRow>(`SELECT channel,public_config_json,version,updated_at,mode,delivery_engine
    ${secrets ? ',secret_config_enc,test_event_code' : ''} FROM d4u_tracking_channel_config`)
  return Object.fromEntries(rows.filter(row=>TRACKING_CHANNELS.includes(row.channel)).map(row=>[row.channel,row]))
}

function publicDefaults(env:NodeJS.ProcessEnv) {
  const ga4 = env.ANALYTICS_GA4_MEASUREMENT_ID || env.GA4_MEASUREMENT_ID || env.NEXT_PUBLIC_GA4_MEASUREMENT_ID
  const meta = env.META_PIXEL_ID || env.NEXT_PUBLIC_META_PIXEL_ID
  const pin = env.PINTEREST_TAG_ID || env.NEXT_PUBLIC_PINTEREST_TAG_ID
  const ads = env.GOOGLE_ADS_CONVERSION_ID || env.NEXT_PUBLIC_GOOGLE_ADS_CONVERSION_ID
  const tiktok = env.TIKTOK_PIXEL_ID || env.NEXT_PUBLIC_TIKTOK_PIXEL_ID
  const clarity = env.CLARITY_PROJECT_ID || env.NEXT_PUBLIC_CLARITY_PROJECT_ID
  const gtm = env.GTM_CONTAINER_ID || env.NEXT_PUBLIC_GTM_CONTAINER_ID
  return {
    ga4:{enabled:!!ga4,measurement_id:ga4},meta:{enabled:!!meta,pixel_id:meta},
    google_ads:{enabled:!!ads,conversion_id:ads},pinterest:{enabled:!!pin,tag_id:pin},
    tiktok:{enabled:!!tiktok,pixel_id:tiktok},clarity:{enabled:!!clarity,project_id:clarity},
    gtm_restricted:{enabled:!!gtm,container_id:gtm},site_verifications:[],
  }
}

export function publicChannels(rows:ChannelRows,env = process.env):TrackingPublicChannels {
  const defaults = publicDefaults(env)
  return Object.fromEntries(TRACKING_CHANNELS.map(key=>{
    try {
      const raw = rows[key]?.public_config_json ?? defaults[key]
      return [key,parseTrackingPublicConfig(key,raw)]
    } catch {
      // Invalid environment or historical rows must not escape the strict projection.
      return [key,parseTrackingPublicConfig(key,key==='site_verifications' ? [] : {})]
    }
  })) as TrackingPublicChannels
}

export function storeConfig(rows:ChannelRows,env = process.env):StoreTrackingPublicConfig {
  const {site_verifications,...channels} = publicChannels(rows,env)
  const configured = Object.values(rows)
  const gates = productionGates(env)
  return {channels,site_verifications,version:configured.reduce((v,c)=>v+c.version,0),
    updated_at:configured.length ? new Date(Math.max(...configured.map(c=>new Date(c.updated_at).getTime()))).toISOString() : null,
    environment:gates.node_env && gates.business_environment ? 'production' :
      env.NODE_ENV==='test' || env.BUSINESS_ENVIRONMENT==='test' ? 'test' : 'development'}
}

const keys:Partial<Record<Key,string[]>> = {
  meta:['access_token'],pinterest:['access_token','ad_account_id'],ga4:['api_secret'],
  google_ads:['developer_token','refresh_token','client_id','client_secret'],tiktok:['access_token'],
}
export function parseSecrets(channel:Key, value:unknown) {
  const fields = keys[channel]
  if (!fields) throw new TrackingInputError()
  const input = trackingObject(value,[...fields,'zernio_api_key'])
  const required = Object.keys(input).length===1 && input.zernio_api_key!==undefined ? ['zernio_api_key'] : fields
  if (required.some(k=>!input[k]) || Object.values(input).some(v=>typeof v!=='string' || !/^[!-~]{1,4096}$/.test(v)) ||
      ('ad_account_id' in input && !/^\d{1,32}$/.test(String(input.ad_account_id)))) throw new TrackingInputError()
  return input as Record<string,string>
}

export function credentials(key:Key,row?:ChannelRow,env = process.env):Record<string,string|undefined> {
  if (row?.secret_config_enc) {
    const values = openTracking('channel:'+key,row.secret_config_enc)
    return {...values,zernio_api_key:values.zernio_api_key || env.ANALYTICS_ZERNIO_API_KEY}
  }
  const fallback:Partial<Record<Key,Record<string,string|undefined>>> = {
    meta:{access_token:env.META_CAPI_ACCESS_TOKEN},
    pinterest:{access_token:env.PINTEREST_CAPI_ACCESS_TOKEN,ad_account_id:env.PINTEREST_AD_ACCOUNT_ID || env.PINTEREST_CAPI_AD_ACCOUNT_ID},
    ga4:{api_secret:env.GA4_MP_API_SECRET || env.ANALYTICS_GA4_API_SECRET},
    google_ads:{developer_token:env.GOOGLE_ADS_DEVELOPER_TOKEN,refresh_token:env.GOOGLE_ADS_REFRESH_TOKEN,
      client_id:env.GOOGLE_ADS_CLIENT_ID,client_secret:env.GOOGLE_ADS_CLIENT_SECRET},
    tiktok:{access_token:env.TIKTOK_CAPI_ACCESS_TOKEN},
  }
  return {...fallback[key],zernio_api_key:env.ANALYTICS_ZERNIO_API_KEY}
}

export function secretStatus(key:Key,values:Record<string,string|undefined>,relay=false) {
  const value = relay ? values.zernio_api_key : values[keys[key]?.[0] ?? '']
  return {has_secret:!!value,secret_hint:value ? '••••'+(value.length>4 ? value.slice(-4) : '') : null}
}

export function channelSettings(channel:Key,rows:ChannelRows,env = process.env) {
  const row = rows[channel]
  if (row) return row
  const prefix = channel==='ga4' ? 'ANALYTICS_GA4_MP' : channel==='meta' ? 'META_CAPI' : channel==='pinterest' ? 'PINTEREST_CAPI' : ''
  const legacy = channel==='meta' && !env.META_CAPI_ENABLED && env.ANALYTICS_ZERNIO_ENABLED==='true'
  const source = legacy ? 'ANALYTICS_ZERNIO' : prefix
  const enabled = source && env[source+'_ENABLED']==='true'
  const mode = enabled ? TRACKING_MODES.find(m=>m===env[source+'_MODE']) ?? 'dry_run' : 'disabled'
  return {channel,version:0,mode,delivery_engine:legacy ? 'zernio' : 'direct',
    test_event_code:(legacy ? env.ANALYTICS_ZERNIO_TEST_CODE : channel==='meta' ? env.META_CAPI_TEST_EVENT_CODE : null) || null} as const
}
