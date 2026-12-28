import { TrackingKeyError } from './envelope'
import { TRACKING_ADAPTERS, type TrackingChannelKey } from '../../shared/contracts'
import { channelSettings, credentials, publicChannels, type ChannelRows } from './channels'
import { Ga4MpTrackingAdapter, ga4MpConfig } from './ga4-mp'
import { MetaCapiTrackingAdapter, PinterestCapiTrackingAdapter } from './capi'
import { ZernioTrackingAdapter, zernioConfig } from './zernio'
import type { TrackingDestinationAdapter } from './adapter'

export const deliveryChannels = ['meta','pinterest','ga4','google_ads','tiktok'] as const
export function adapterChannel(adapter:string) {
  return adapter==='zernio' || adapter==='meta_capi' ? 'meta' : adapter==='ga4_mp' ? 'ga4' :
    adapter==='pinterest_capi' ? 'pinterest' : adapter.replace(/^zernio_/,'')
}

export function directAdapter(channel:'meta'|'pinterest'|'ga4',rows:ChannelRows,test=false,env=process.env) {
  const config = publicChannels(rows,env)
  const settings = channelSettings(channel,rows,env)
  const secret = credentials(channel,rows[channel],env)
  const mode = test ? 'test' : settings.mode
  const enabled = test || (mode!=='disabled' && (!rows[channel] || config[channel].enabled))
  if (channel==='ga4') {
    if (!rows.ga4 && !test) return new Ga4MpTrackingAdapter(ga4MpConfig({...env,
      ANALYTICS_GA4_MEASUREMENT_ID:env.ANALYTICS_GA4_MEASUREMENT_ID || config.ga4.measurement_id || undefined}))
    return new Ga4MpTrackingAdapter(ga4MpConfig({...env,ANALYTICS_GA4_MP_ENABLED:String(enabled),
      ANALYTICS_GA4_MP_MODE:mode==='disabled' ? 'dry_run' : mode,
      ANALYTICS_GA4_MEASUREMENT_ID:config.ga4.measurement_id ?? undefined,
      GA4_MP_API_SECRET:secret.api_secret,ANALYTICS_GA4_API_SECRET:undefined}))
  }
  const common = {enabled,mode,env,accessToken:secret.access_token}
  return channel==='meta' ? new MetaCapiTrackingAdapter({...common,pixelId:config.meta.pixel_id,
    testEventCode:settings.test_event_code}) : new PinterestCapiTrackingAdapter({...common,adAccountId:secret.ad_account_id})
}

function relayName(channel:TrackingChannelKey) {
  return TRACKING_ADAPTERS.find(key=>key===(channel==='meta' ? 'zernio' : 'zernio_'+channel))!
}

function relay(channel:TrackingChannelKey,rows:ChannelRows,env:NodeJS.ProcessEnv):TrackingDestinationAdapter {
  const row = rows[channel]!
  const prefix = 'ANALYTICS_ZERNIO_'+channel.toUpperCase()
  const config = zernioConfig({...env,ANALYTICS_ZERNIO_ENABLED:'true',ANALYTICS_ZERNIO_MODE:row.mode,
    ANALYTICS_ZERNIO_API_KEY:credentials(channel,row,env).zernio_api_key || env.ANALYTICS_ZERNIO_API_KEY,
    ANALYTICS_ZERNIO_TEST_CODE:row.test_event_code ?? undefined,
    ANALYTICS_ZERNIO_PROFILE_ID:env[prefix+'_PROFILE_ID'] || env.ANALYTICS_ZERNIO_PROFILE_ID,
    ANALYTICS_ZERNIO_DESTINATION_IDS:env[prefix+'_DESTINATION_IDS'] || (channel==='meta' ? env.ANALYTICS_ZERNIO_DESTINATION_IDS : undefined)})
  // Only the legacy Meta profile may rely on catch-all forwarding rules.
  if (channel!=='meta' && !config.destinations) config.errors.push('Missing channel-specific Zernio destinations')
  const adapter = new ZernioTrackingAdapter(config)
  const name = relayName(channel)
  return {name,enabled:true,mode:adapter.mode,warnings:adapter.warnings,testCodeConfigured:adapter.testCodeConfigured,
    deliver:(event,identity)=>adapter.deliver(event,identity)}
}

export function runtimeAdapters(rows:ChannelRows,env=process.env) {
  const config = publicChannels(rows,env)
  const adapters:TrackingDestinationAdapter[] = []
  for (const key of deliveryChannels) {
    const row = rows[key]
    if (!row && key==='meta' && !env.META_CAPI_ENABLED) {
      const legacy = new ZernioTrackingAdapter(zernioConfig(env))
      if (legacy.enabled || legacy.mode==='dry_run') adapters.push(legacy)
      continue
    }
    if (row && (row.mode==='disabled' || !config[key].enabled)) continue
    try {
      if (row?.delivery_engine==='zernio') adapters.push(relay(key,rows,env))
      else if (key!=='google_ads' && key!=='tiktok') {
        const adapter = directAdapter(key,rows,false,env)
        if (adapter.enabled) adapters.push(adapter)
      }
    } catch (error) {
      if (!(error instanceof TrackingKeyError) || !row || row.mode==='disabled') throw error
      // Quarantine one invalid envelope without dropping deliveries to healthy siblings.
      const name = row.delivery_engine==='zernio' ? relayName(key) :
        key==='ga4' ? 'ga4_mp' : key==='meta' ? 'meta_capi' : 'pinterest_capi'
      adapters.push({name,enabled:true,mode:row.mode,...(name==='ga4_mp' && {subscription:'ga4_conversions' as const}),
        async deliver() { return {status:'failed',request:{},error:'Tracking key unavailable',retry:false} }})
    }
  }
  return adapters
}
