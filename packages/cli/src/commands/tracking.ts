import { validateTrackingRules, trackingRuleContext, TRACKING_AD_KEYS, type AdminTrackingRulesResponse } from '../../../contracts/src/tracking-rules'
import { parseInquirySummaryResponse, parseInquirySummaryQuery, previewInquiryTracking } from '../../../contracts/src/inquiry-tracking'
import { createInterface } from 'node:readline/promises'
import { Writable } from 'node:stream'
import { TRACKING_CHANNELS, TRACKING_DELIVERY_MODES, TRACKING_ENGINES, TRACKING_STATUSES,
  parseTrackingPublicConfig, trackingInteger, trackingOption, trackingId, type AdminTrackingChannelsResponse } from '../../../contracts/src/tracking'
import { api, ApiError, output, readJson } from '../runtime'
import { UpgradeRequired } from '../version'

export const trackingFlags = {
  'tracking schema':[], 'tracking audit':['hours'], 'tracking rules list':['state'],
  'tracking rules set':['file','rule-id','expected-revision'], 'tracking rules validate':['file'],
  'tracking rules preview':['url','utm-campaign','ad-id','campaign-id','file'],
  'tracking rules publish':['note','confirm-production'], 'tracking rules rollback':['release-version','confirm-production'],
  'tracking summary':['environment','from','until','account','ads','landing-page','channel','component','group-by','check'],
  'tracking preview':['file','offline'],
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

type Options = Record<string,string|boolean|undefined>
function showRules(title:string,result:unknown) {
  output(result,()=>{
    console.log(title)
    console.log(JSON.stringify(result,null,2))
  })
}
function showDocument(title:string,result:Partial<AdminTrackingRulesResponse>) {
  output(result,()=>{
    console.log(title+'  '+result.revision)
    for (const state of ['draft','published'] as const) {
      const section = result[state]
      if (section===undefined) continue
      const label = state==='draft' ? '草稿 / Draft' : '已发布 / Published'
      if (!section) { console.log(label+'  —'); continue }
      console.log(label+'  v'+section.version+'  ('+section.rules.length+')')
      for (const rule of section.rules) {
        const trigger = rule.trigger.type+('track_id' in rule.trigger ? ' '+rule.trigger.track_id : '')
        console.log([rule.enabled ? 'ON' : 'OFF',rule.id,rule.name,trigger,'→',rule.emit.event_name,
          rule.emit.targets.join(', ')].join('  '))
      }
    }
    if (result.history?.length) console.log('历史 / History  '+result.history.map(h=>'v'+h.version).join(', '))
  })
}
function fileRules(file:string) {
  const value:unknown = readJson(file)
  return Array.isArray(value) ? value : [value]
}
async function ruleCommand(key:string,opts:Options) {
  const path = 'tracking/rules'
  if (key==='tracking rules validate' && typeof opts.file==='string') {
    const {errors,warnings} = validateTrackingRules(fileRules(opts.file))
    if (errors.length) process.exitCode = 1
    return showRules('本地规则校验 / Local validation',{valid:!errors.length,errors,warnings})
  }
  const client = api()
  if (key==='tracking schema') return showRules('埋点契约 / Tracking schema',await client.request('tracking/schema'))
  if (key==='tracking audit') return showRules('上报体检 / Tracking audit',
    await client.request('tracking/audit?hours='+trackingInteger(opts.hours ?? 24,1,720)))
  const list = ()=>client.request<AdminTrackingRulesResponse>(path)
  if (key==='tracking rules list') {
    const state = trackingOption(opts.state ?? 'all',['draft','published','all'] as const)
    const result = await list()
    return showDocument('埋点规则 / Tracking rules',state==='all' ? result : {revision:result.revision,[state]:result[state]})
  }
  if (key==='tracking rules set') {
    if (typeof opts.file!=='string') throw Error('Provide --file <rules.json>')
    const input = readJson(opts.file)
    const id = opts['rule-id']
    const rules = Array.isArray(input) ? input : [input]
    const selected = id===undefined ? rules : rules.filter(rule=>rule?.id===id)
    if (id!==undefined && selected.length!==1) throw Error('Expected exactly one matching --rule-id')
    const {errors} = validateTrackingRules(selected)
    if (errors.length) throw Error('规则无效 / Invalid rules. Run tracking rules validate --file <rules.json>')
    const expected_revision = opts['expected-revision'] ?? (await list()).revision
    if (typeof expected_revision!=='string' || !/^[a-f0-9]{64}$/.test(expected_revision)) throw Error('Invalid revision')
    const update = Array.isArray(input) && id===undefined ? {rules} : {upsert:selected[0]}
    return showDocument('已保存草稿 / Draft saved',await client.request(path,{expected_revision,...update},'PUT'))
  }
  if (key==='tracking rules validate') {
    const result = await client.request<{valid:boolean}>(path+'/validate',{})
    if (result.valid===false) process.exitCode = 1
    return showRules('草稿校验 / Draft validation',result)
  }
  if (key==='tracking rules preview') {
    if (typeof opts.url!=='string') throw Error('Provide --url <url>')
    const context = trackingRuleContext(opts.url)
    const url = new URL(context.path,'https://store.invalid')
    for (const name of TRACKING_AD_KEYS) if (context.ads[name]) url.searchParams.set(name,context.ads[name])
    const rules = typeof opts.file==='string' ? fileRules(opts.file) : undefined
    if (rules && validateTrackingRules(rules).errors.length) throw Error('Invalid rules file')
    return showRules('模拟命中 / Preview matches',await client.request(path+'/preview',{
      url:url.pathname+url.search,utm_campaign:opts['utm-campaign'],ad_id:opts['ad-id'],campaign_id:opts['campaign-id'],rules,
    }))
  }
  if (process.env.D4U_ACTOR_MODE==='ai') throw Error('AI_PRODUCTION_MODE_FORBIDDEN')
  if (!opts['confirm-production']) throw Error('Provide --confirm-production')
  const publish = key==='tracking rules publish'
  const target_version = opts['release-version']===undefined ? undefined : trackingInteger(opts['release-version'],1,Number.MAX_SAFE_INTEGER)
  const expected_revision = (await list()).revision
  return showDocument(publish ? '发布结果 / Published rules' : '回滚结果 / Rollback',
    await client.request(path+(publish ? '/publish' : '/rollback'),{confirm_production:true,expected_revision,note:opts.note,target_version}))
}

export async function trackingCommand(key:string,args:string[],opts:Record<string,string|boolean|undefined>) {
  if (key.startsWith('tracking rules ') || key==='tracking schema' || key==='tracking audit') {
    if (args.length) throw Error('Unexpected arguments. Run d4u --help')
    return ruleCommand(key,opts)
  }
  if (key==='tracking preview') {
    if (args.length || opts.offline!==true || typeof opts.file!=='string') throw Error('INVALID_PREVIEW')
    return output(previewInquiryTracking(readJson(opts.file)))
  }
  if (key==='tracking summary') {
    if (args.length) throw Error('UNSUPPORTED_FILTER')
    const query = parseInquirySummaryQuery(Object.fromEntries(Object.entries(opts)
      .filter(([flag])=>flag!=='json').map(([flag,value])=>[flag.replace('-','_'),value])))
    const search = new URLSearchParams()
    for (const [name,value] of Object.entries(query)) search.set(name,String(value))
    try {
      const result = await api().get('tracking/inquiry-summary?'+search)
      return output(parseInquirySummaryResponse(result))
    } catch (error) {
      if (error instanceof ApiError || error instanceof UpgradeRequired) throw error
      throw new ApiError(503,'SUMMARY_UNAVAILABLE')
    }
  }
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
