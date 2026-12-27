import { createInterface } from 'node:readline/promises'
import { Writable } from 'node:stream'
import { TRACKING_CHANNELS, TRACKING_DELIVERY_MODES, TRACKING_ENGINES, TRACKING_STATUSES,
  parseTrackingPublicConfig, trackingInteger, trackingOption, trackingId, type AdminTrackingChannelsResponse } from '../../../contracts/src/tracking'
import { api, ApiError, output, readJson } from '../runtime'
import { UpgradeRequired } from '../version'

export const trackingFlags = {
  'tracking channels list':[], 'tracking channel set':['public-json','mode','engine','test-code','expected-version','confirm-production'],
  'tracking secret set':['stdin'], 'tracking verify-meta list':[], 'tracking verify-meta set':[], 'tracking verify-meta rm':[],
  'tracking test-event':['event'], 'tracking events list':['channel','status','limit'],
  'tracking replay':[], 'tracking attribution show':[],
}

async function privateInput(stdin:boolean) {
  let data = ''
  if (stdin) {
    if (process.stdin.isTTY) throw Error('Pipe secret JSON to --stdin or omit it for hidden input')
    for await (const chunk of process.stdin) {
      data += chunk
      if (data.length>32768) throw Error('Secret JSON too large')
    }
  } else {
    if (!process.stdin.isTTY) throw Error('Provide --stdin for piped secret JSON')
    const muted = new Writable({write(_chunk,_enc,done) { done() }})
    const prompt = createInterface({input:process.stdin,output:muted,terminal:true,historySize:0})
    process.stderr.write('Secret JSON (hidden): ')
    try { data = await prompt.question('') }
    finally { prompt.close(); process.stderr.write('\n') }
  }
  try {
    const value = JSON.parse(data)
    if (value && typeof value==='object' && !Array.isArray(value)) return value
  } catch { /* JSON.parse errors can contain raw fragments. */ }
  throw Error('Expected a JSON object with channel credentials')
}

export async function trackingCommand(key:string,args:string[],opts:Record<string,string|boolean|undefined>) {
  const count = key.endsWith(' list') ? 0 : key==='tracking verify-meta set' ? 2 : 1
  if (args.length!==count) throw Error('Unexpected arguments. Run d4u --help')
  const client = api()
  const list = ()=>client.request<AdminTrackingChannelsResponse>('tracking/channels')
  const ai = process.env.D4U_ACTOR_MODE==='ai'
  if (key==='tracking channels list') return output(await list())
  if (key.startsWith('tracking verify-meta ')) {
    const state = (await list()).channels.find(c=>c.channel==='site_verifications')
    if (!state || !Array.isArray(state.public_config)) throw Error('Missing site verifications')
    if (key.endsWith(' list')) return output(state.public_config)
    const [name,content] = args
    const next = state.public_config.filter(item=>item.name!==name)
    if (content!==undefined) next.push({name,content})
    else if (next.length===state.public_config.length) throw Error('Verification not found')
    return output(await client.request('tracking/channels/site_verifications',{
      public_config:parseTrackingPublicConfig('site_verifications',next),expected_version:state.version},'PUT'))
  }
  if (key==='tracking events list') {
    const q = new URLSearchParams({limit:String(trackingInteger(opts.limit ?? 20,1,100))})
    if (opts.channel!==undefined) q.set('channel',trackingOption(opts.channel,TRACKING_CHANNELS))
    if (opts.status!==undefined) q.set('status',trackingOption(opts.status,TRACKING_STATUSES))
    return output(await client.request('tracking/events?'+q))
  }
  if (key==='tracking replay') return output(await client.request('tracking/events/'+trackingId(args[0])+'/replay',{}))
  if (key==='tracking attribution show') return output(await client.request('tracking/attributions?id='+trackingId(args[0])))
  const channel = trackingOption(args[0],TRACKING_CHANNELS)
  const path = 'tracking/channels/'+channel
  if (key==='tracking test-event') {
    trackingOption(channel,['meta','pinterest','ga4'])
    return output(await client.request(path+'/test-event',{event:trackingOption(opts.event ?? 'purchase',['purchase','lead'])}))
  }
  if (key==='tracking secret set') {
    if (ai) throw Error('AI_SECRET_WRITE_FORBIDDEN')
    if (!client.url.startsWith('https://')) throw Error('HTTPS_REQUIRED')
    const value = await privateInput(!!opts.stdin)
    try {
      const result = await client.request<{has_secret:boolean;secret_hint:string|null}>(path+'/secret',value,'PUT')
      return output({has_secret:result.has_secret===true,secret_hint:/^••••.{0,4}$/.test(result.secret_hint ?? '') ? result.secret_hint : null})
    } catch (error) {
      if (error instanceof UpgradeRequired) throw error
      throw Error('Secret update failed'+(error instanceof ApiError ? ' HTTP '+error.status : ''))
    }
  }
  if (typeof opts['public-json']!=='string') throw Error('Provide --public-json <file>')
  const mode = opts.mode===undefined ? undefined : trackingOption(opts.mode,TRACKING_DELIVERY_MODES)
  if (mode==='production' && ai) throw Error('AI_PRODUCTION_MODE_FORBIDDEN')
  if (mode==='production' && !opts['confirm-production']) throw Error('Provide --confirm-production')
  const delivery_engine = opts.engine===undefined ? undefined : trackingOption(opts.engine,TRACKING_ENGINES)
  const expected_version = opts['expected-version']===undefined ? undefined : trackingInteger(opts['expected-version'],0,2147483646)
  const public_config = parseTrackingPublicConfig(channel,readJson(opts['public-json']))
  return output(await client.request(path,{public_config,mode,delivery_engine,expected_version,
    test_event_code:opts['test-code']==='' ? null : opts['test-code']},'PUT'))
}
