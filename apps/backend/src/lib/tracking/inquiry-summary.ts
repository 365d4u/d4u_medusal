import type {
  InquiryCounts, InquiryGap, InquiryGroup, InquiryHistory, InquiryOther, InquiryPath,
  InquiryStatus, InquirySummaryQuery, InquirySummaryResponse, SiteBehaviorEvent,
} from '../../shared/contracts/inquiry-tracking'
import type { TrackingDatabase } from '../../modules/tracking/service'
import { history, RULE, type InquirySettings } from './behavior'

type Row = Omit<SiteBehaviorEvent,'occurred_at'> & {
  occurred_at:Date; created_at:Date; id:string; arrival:string; duplicate_count:number; is_valid_inquiry_click:boolean
  attribution_match_type:string; prior_click:boolean; prior_page:boolean; simultaneous:boolean
}
const maxEvents = 200000
export class SummaryLimit extends Error {}

// One statement snapshot. Restrict by arrival, then include later actions in
// those visits, even beyond until. Never join visitors on a missing session.
async function events(db:TrackingDatabase,q:InquirySummaryQuery,asOf:string) {
  const {rows} = await db.query<Row>(`
    WITH candidates AS (
      SELECT DISTINCT ON (session_id,anonymous_id,CASE WHEN session_id IS NULL THEN id END)
        id,session_id,anonymous_id,environment,occurred_at,ad_account_id,ad_id,landing_page,page_path
      FROM public.d4u_site_behavior_event
      WHERE environment=$1 AND occurred_at >= $2 AND occurred_at < $3 AND occurred_at <= $4
      ORDER BY session_id,anonymous_id,CASE WHEN session_id IS NULL THEN id END,
        occurred_at,sequence NULLS LAST,event_name='page_view' DESC,id
    ), arrivals AS MATERIALIZED (
      SELECT c.*,h.prior_page,h.prior_click,h.simultaneous
      FROM candidates c
      LEFT JOIN LATERAL (
        SELECT bool_or(p.event_name='page_view' AND p.occurred_at<c.occurred_at) prior_page,
          bool_or(p.is_valid_inquiry_click AND p.occurred_at<c.occurred_at) prior_click,
          bool_or(p.occurred_at=c.occurred_at AND p.session_id IS DISTINCT FROM c.session_id) simultaneous
        FROM public.d4u_site_behavior_event p
        WHERE p.environment=$1 AND p.anonymous_id=c.anonymous_id
          AND p.occurred_at BETWEEN c.occurred_at - interval '${history.window_days} days' AND c.occurred_at
      ) h ON true
      WHERE ($5::text IS NULL OR c.ad_account_id=$5)
        AND ($6::text[] IS NULL OR c.ad_id=ANY($6))
        AND ($7::text IS NULL OR coalesce(c.landing_page,c.page_path)=$7)
        AND NOT EXISTS (SELECT 1 FROM public.d4u_site_behavior_event p
          WHERE p.environment=$1 AND p.session_id=c.session_id
            AND p.anonymous_id IS NOT DISTINCT FROM c.anonymous_id AND p.occurred_at<$2)
    )
    SELECT a.id AS arrival,a.prior_page,a.prior_click,a.simultaneous,
      e.id,e.occurred_at,e.created_at,e.sequence,e.event_name,e.page_path,e.landing_page,e.session_id,e.anonymous_id,
      e.ad_account_id,e.ad_id,e.attribution_match_type,e.action,e.channel,e.target_type,e.component_id,
      e.duplicate_count,e.is_valid_inquiry_click
    FROM arrivals a CROSS JOIN LATERAL (
      SELECT * FROM public.d4u_site_behavior_event r
      WHERE r.environment=$1 AND r.session_id=a.session_id
        AND r.anonymous_id IS NOT DISTINCT FROM a.anonymous_id AND r.occurred_at BETWEEN a.occurred_at AND $4
      UNION ALL
      SELECT * FROM public.d4u_site_behavior_event r WHERE a.session_id IS NULL AND r.id=a.id
    ) e
    LIMIT ${maxEvents+1}`,[q.environment,q.from,q.until,asOf,q.account??null,q.ads??null,q.landing_page??null])
  if (rows.length>maxEvents) throw new SummaryLimit()
  const visits = new Map<string,Row[]>()
  for (const row of rows) {
    const visit = visits.get(row.arrival) ?? []
    visit.push(row)
    visits.set(row.arrival,visit)
  }
  return [...visits.values()].map(visit=>visit.sort(compare)).sort((a,b)=>compare(a[0],b[0]))
}
function compare(a:Row,b:Row) {
  return a.occurred_at.getTime()-b.occurred_at.getTime() ||
    (a.sequence??Infinity)-(b.sequence??Infinity) || Number(b.event_name==='page_view')-Number(a.event_name==='page_view') ||
    a.id.localeCompare(b.id)
}

function classifyHistory(row:Row,config:InquirySettings):InquiryHistory {
  const end = row.occurred_at.toISOString()
  const start = new Date(row.occurred_at.getTime()-history.window_days*86400000).toISOString()
  if (row.prior_click) return 'prior_inquiry_click'
  if (row.simultaneous || !row.session_id || !config.available_since || config.available_since>start ||
      config.gaps.some(g=>g.from<end && g.until>start)) return 'history_unknown'
  return row.prior_page ? 'prior_browse_only' : 'first_identifiable'
}

function other(e:Row):InquiryOther {
  if (e.action==='open_panel' || e.target_type==='panel_open') return 'panel_open'
  if (e.action==='copy' || e.target_type==='copy') return 'copy'
  if (e.target_type && e.target_type!=='direct_chat' && e.target_type!=='unknown') return e.target_type
  return 'unknown_target'
}

class Counts {
  visitors = new Set<string>()
  private depth = new Map<string,Row>()
  private firstClick = new Map<string,Row>()
  clicked = new Set<string>()
  clicks = 0
  dimensions:Partial<InquiryGroup> = {}
  // Channel and component filters must not change either browsing metric.
  observe(visitor:string,row:Row,continued:boolean) {
    const earlier = this.depth.get(visitor)
    if (continued && (!earlier || compare(row,earlier)<0)) this.depth.set(visitor,row)
    const click = this.firstClick.get(visitor)
    if (row.is_valid_inquiry_click && (!click || compare(row,click)<0)) this.firstClick.set(visitor,row)
  }
  click(visitor:string|null|undefined) {
    this.clicks++
    if (visitor) this.clicked.add(visitor)
  }
  values():InquiryCounts {
    let continued_visitors = 0
    for (const [visitor,row] of this.depth) {
      const click = this.firstClick.get(visitor)
      if (!click || compare(row,click)<0) continued_visitors++
    }
    return {visitors:this.visitors.size,continued_visitors,
      clicks:this.clicks,click_visitors:this.clicked.size}
  }
}

function coverage(q:InquirySummaryQuery,asOf:string,config:InquirySettings,reasons:Set<InquiryGap['reason']>) {
  const gaps:InquiryGap[] = []
  const {from,until} = q
  const since = config.available_since
  if (!since) gaps.push({from,until,reason:'not_enabled'})
  else if (since>from) gaps.push({from,until:since<until?since:until,reason:'before_coverage'})
  for (const g of config.gaps) if (g.from<until && g.until>from)
    gaps.push({from:g.from<from ? from:g.from,until:g.until>until ? until:g.until,reason:'outage'})
  for (const reason of reasons) gaps.push({from,until,reason})
  const pending = new Date(Date.parse(asOf)-history.late_wait_minutes*60000).toISOString()
  if (until>pending && !reasons.has('pending')) gaps.push({from:pending>from ? pending:from,until,reason:'pending'})
  const status:InquiryStatus = !since || since>=until || gaps.some(g=>g.reason==='outage' && g.from===from && g.until===until)
    ? 'unavailable' : gaps.some(g=>g.reason!=='pending') ? 'partial' : gaps.length ? 'provisional' : 'complete'
  return {status,gaps,available_since:since,data_source:'d4u_site_behavior_event' as const}
}

export async function inquirySummary(db:TrackingDatabase,q:InquirySummaryQuery,config:InquirySettings,
  asOf=new Date().toISOString()):Promise<InquirySummaryResponse> {
  const visits = await events(db,q,asOf)
  const total = new Counts()
  const buckets = new Map<string,Counts>()
  const clickGroup = q.group_by==='channel' || q.group_by==='component'
  function bucket(dimensions:Partial<InquiryGroup>) {
    const key = JSON.stringify(dimensions)
    if (!buckets.has(key)) {
      if (buckets.size>=1000) throw new SummaryLimit()
      const counts = new Counts()
      counts.dimensions = dimensions
      buckets.set(key,counts)
    }
    return buckets.get(key)!
  }
  const histories = new Map<string,InquiryHistory>()
  const reasons = new Set<InquiryGap['reason']>()
  const first = new Map<string,{row:Row;path:InquiryPath}>()
  const paths = {first_screen:0,same_page:0,cross_page:0,unknown:0}
  const other_actions = {panel_open:0,copy:0,social_profile:0,live_stream:0,video:0,phone:0,email:0,unknown_target:0}
  const check = {unmatched_source:0,ad_conflicts:0,unknown_targets:0,missing_anonymous_id:0,duplicate_events:0,
    missing_paths:0,status_breakdown:{no_sample:0,not_enabled:0,outage:0,partial:0,provisional:0,complete:0}}
  const cutoff = Date.parse(asOf)
  const wait = history.late_wait_minutes*60000
  for (const visit of visits) {
    const a = visit[0]
    const visitor = a.anonymous_id
    const landing = a.landing_page ?? a.page_path
    const attributed = ['exact_ad','utm_unique'].includes(a.attribution_match_type)
    const conflict = visit.some(e=>e.attribution_match_type==='conflict' ||
      (e.ad_id && a.ad_id && e.ad_id!==a.ad_id) ||
      (e.ad_account_id && a.ad_account_id && e.ad_account_id!==a.ad_account_id))
    check.duplicate_events+=visit.reduce((sum,e)=>sum+e.duplicate_count,0)
    if (conflict) {
      check.ad_conflicts++
      reasons.add('ad_conflict')
      continue
    }
    if (a.attribution_match_type==='missing') check.unmatched_source++
    if (q.account && !attributed) continue
    if (a.event_name!=='page_view') reasons.add('missing_arrival')
    if (!visitor) {
      check.missing_anonymous_id+=visit.length
      reasons.add('missing_identity')
    }
    if (visit[visit.length-1].occurred_at.getTime()>cutoff-history.session_idle_minutes*60000 ||
        visit.some(e=>e.created_at.getTime()>cutoff-wait && e.created_at.getTime()<=cutoff &&
          e.created_at.getTime()-e.occurred_at.getTime()>wait))
      reasons.add('pending')
    const group = clickGroup ? undefined : bucket(q.group_by==='landing_page' ? {landing_page:landing} :
      {account:attributed ? a.ad_account_id:null,...(q.group_by==='ad' && {ad:attributed ? a.ad_id:null})})
    if (visitor) {
      total.visitors.add(visitor)
      group?.visitors.add(visitor)
      if (!histories.has(visitor)) histories.set(visitor,classifyHistory(a,config))
    }
    let ordered = !!a.session_id && a.event_name==='page_view'
    let screen = false, deeper = false, crossed = false
    let currentPage = a.page_path
    let previous = -1
    for (const e of visit) {
      if (e.sequence==null || e.sequence<=previous) ordered = false
      previous = e.sequence ?? previous
      if (e.event_name==='page_view' || e.event_name==='next_page') {
        currentPage = e.page_path
        if (currentPage!==landing) crossed = true
        screen = false
      } else if (e.page_path!==currentPage) ordered = false
      else if (e.event_name==='module_view' && e.component_id) {
        if (e.component_id==='first_screen') screen = true
        else deeper = true
      }
      if (visitor) {
        const continued = ordered && (crossed || deeper)
        total.observe(visitor,e,continued)
        group?.observe(visitor,e,continued)
      }
      if (!['inquiry_click','contact_other'].includes(e.event_name) ||
          (q.channel && q.channel!==e.channel) || (q.component && q.component!==e.component_id)) continue
      if (!e.is_valid_inquiry_click) {
        other_actions[other(e)]++
        continue
      }
      total.click(visitor)
      const target = group ?? bucket(q.group_by==='channel' ? {channel:e.channel!} : {component:e.component_id??'unknown'})
      target.click(visitor)
      if (!visitor) continue
      const saved = first.get(visitor)
      if (!saved || compare(e,saved.row)<0) {
        const path = !ordered ? 'unknown' : crossed ? 'cross_page' : deeper ? 'same_page' : screen ? 'first_screen' : 'unknown'
        first.set(visitor,{row:e,path})
      }
    }
  }
  for (const {path} of first.values()) paths[path]++
  const empty = ()=>({visitors:0,click_visitors:0})
  const revisit_groups = {prior_inquiry_click:empty(),prior_browse_only:empty(),first_identifiable:empty(),history_unknown:empty()}
  for (const [visitor,kind] of histories) {
    revisit_groups[kind].visitors++
    if (total.clicked.has(visitor)) revisit_groups[kind].click_visitors++
  }
  const info = coverage(q,asOf,config,reasons)
  const status = info.status
  const complete = status==='complete'
  const unknown = {visitors:null,continued_visitors:null,clicks:null,click_visitors:null}
  const valuesTotal = total.values()
  const groups = [...buckets.entries()].sort(([a],[b])=>a<b ? -1 : a>b ? 1 : 0).map(([,b])=>{
    const values = b.values()
    if (clickGroup) {
      values.visitors=total.visitors.size
      values.continued_visitors=valuesTotal.continued_visitors
    }
    return {...b.dimensions,...(complete ? values : {...unknown,known:values}),
      status:{visitors:status,continued_visitors:status,clicks:status,click_visitors:status}}
  })
  check.missing_paths=paths.unknown
  check.unknown_targets=other_actions.unknown_target
  check.status_breakdown[!config.available_since ? 'not_enabled' : status==='provisional' ? 'provisional' :
    info.gaps.some(g=>g.reason==='outage') ? 'outage' : !complete ? 'partial' : visits.length ? 'complete' : 'no_sample']++
  return {schema:'d4u-inquiry-summary/v1',environment:q.environment,timezone:'Asia/Shanghai',
    from:q.from,until:q.until,as_of:asOf,rule_version:RULE,available_since:config.available_since,
    history:{...history,anonymous_ttl_days:config.anonymous_ttl_days},coverage:info,
    total:complete ? valuesTotal:unknown,...(!complete && {known:valuesTotal}),
    paths,revisit_groups,other_actions,groups,
    unidentified_actions:{count:check.missing_anonymous_id,reason:'missing_anonymous_id'},...(q.check && {check})}
}
