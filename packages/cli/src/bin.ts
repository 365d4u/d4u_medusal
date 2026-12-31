#!/usr/bin/env node
import { feedsCommand, feedFlags } from './commands/feeds'
import { trackingCommand, trackingFlags } from './commands/tracking'
import { pinsCommand, pinsFlags } from './commands/pins'
import { storiesCommand, storiesFlags } from './commands/stories'
import { bannerCommand, bannerFlags } from './commands/banner'
import { categoryCommand, categoryFlags } from './commands/category'
import { parseArgs } from 'node:util'
import { ApiError, setCommand, asJson, configure, logout, output, showConfig } from './runtime'
import { login, whoami } from './commands/iam'
import { readCommand, readFilters } from './commands/read'
import { content } from './commands/content'
import { compress } from './commands/compress'
import { catalog } from './commands/catalog'
import { skillList, skillSync } from './commands/skill'
import { enforceCachedMinimum, notifyUpdate, scheduleUpdateCheck, upgrade } from './commands/upgrade'
import { UpgradeRequired, version } from './version'
import { landingCommand, landingFlags, landingError } from './commands/landing'
import { lpCommand, lpFlags, LpCommandError } from './commands/lp'
import { payCommand, payFlags, handlePayModeError } from './pay'

const usage = [
  'd4u pay create (--title <t> --amount <usd> | --file <items.json>) [--email <e>] [--note <n>] [--short | --no-short] [--dry-run] [--yes | --confirm] [--idempotency-key <uuid>] [--json]',
  'd4u pay list [--status unpaid|paid|void] [--email <e>] [--q <query>] [--limit <1..100>] [--offset <n>] [--json]',
  'd4u pay get <bill_no> [--json]',
  'd4u pay link <bill_no> [--short | --no-short] [--json]',
  'd4u pay resend <bill_no> [--idempotency-key <uuid>] [--json]',
  'd4u pay void <bill_no> [--yes | --confirm] [--json]',
  'd4u feeds status',
  'd4u feeds audit [--platform google|meta|pinterest] [--include-custom] [--limit 50]',
  'd4u feeds sample <google|meta|pinterest> [--include-custom] [--limit 5]',
  'd4u feeds refresh',
  'd4u tracking schema',
  'd4u tracking rules list [--state draft|published|all]',
  'd4u tracking rules set --file <rules.json> [--rule-id <id>] [--expected-revision <rev>]',
  'd4u tracking rules validate [--file <rules.json>]',
  'd4u tracking rules preview --url <url> [--utm-campaign <name>] [--ad-id <id>] [--campaign-id <id>] [--file <rules.json>]',
  'd4u tracking rules publish [--note <text>] --confirm-production',
  'd4u tracking rules rollback [--version <n>] --confirm-production',
  'd4u tracking audit [--hours 24]',
  'd4u tracking channels list',
  'd4u tracking channel set <channel> --public-json <file> [--mode disabled|dry_run|test|production] [--engine direct|zernio] [--test-code <code>] [--expected-version <n>] [--confirm-production]',
  'd4u tracking secret set <channel> [--stdin]',
  'd4u tracking verify-meta list | set <name> <content> | rm <name>',
  'd4u tracking test-event <meta|pinterest|ga4> [--event purchase|lead]',
  'd4u tracking summary --environment <test|production> --from <ISO> --until <ISO> [--account <id> [--ads <id1,id2>]] [--landing-page <path>] [--channel <ch>] [--component <id>] [--group-by <ad|account|landing_page|channel|component>] [--check] [--json]',
  'd4u tracking preview --file <plan.json> --offline [--json]',
  'd4u tracking events list [--channel <channel>] [--status <status>] [--limit 20]',
  'd4u tracking replay <event_id>',
  'd4u tracking attribution show <id>',
  'd4u pins list',
  'd4u pins get [--draft] [--category <scope>]',
  'd4u pins validate <file.json> [--category <scope>]',
  'd4u pins set <file.json> [--category <scope>] [--publish]',
  'd4u pins prepend <file.json> [--category <scope>] [--publish] [--dry-run] [--idempotency-key <key>]',
  'd4u pins remove --id <id> [--category <scope>] [--publish]',
  'd4u pins clear [--category <scope>] [--publish]',
  'd4u pins diff|publish|revoke|history [--category <scope>]',
  'd4u pins rollback --version <n> [--category <scope>]',
  'Pins writes support --expected-revision <n> --expected-live-version <n|none>.',
  'd4u stories list',
  'd4u stories get --placement high-custom|homepage [--draft]',
  'd4u stories media upload --video <file> --poster <file> [--id <id>] [--no-compress] [--placement <p>]',
  'd4u stories validate <items.json> [--placement <p>]',
  'd4u stories prepend <items.json> --placement <p> [--dry-run] [--publish] [--idempotency-key <key>]',
  'd4u stories draft <items.json> --placement <p>',
  'd4u stories revoke|diff|publish|history --placement <p>',
  'd4u stories rollback --placement <p> --version <n>',
  'd4u storefront config',
  'd4u catalog list [--ids <csv> | --handles <csv>] [--q <keyword>] [--category-id <id>] [--category-handle <handle>] [--tag-ids <csv>] [--collection-id <id>] [--new-arrivals] [--sort featured|date|price_asc|price_desc] [--limit <1..100>] [--offset <n>]',
  'd4u catalog get <handle>',
  'd4u landing schema',
  'd4u landing validate <file>',
  'd4u landing preview <file> [--watch] [--draft-id <id>] [--revision <n>]',
  'd4u landing get|status|refresh|revoke <id>',
  'd4u lp list',
  'd4u lp blocks',
  'd4u lp compose <slug> [--preset custom-jewelry|pinterest-lookbook|blank]',
  'd4u lp block scaffold <block-id>',
  'd4u lp scaffold <slug> [--template custom-jewelry|pinterest-lookbook]',
  'd4u lp check [slug] [--static-only]',
  'd4u lp preview <slug> [--dry-run] [--static-only]',
  'd4u lp publish <slug> --confirm',
  'd4u lp rollback --to <ref> --confirm',
  'd4u version | --version | -v',
  'd4u upgrade [--check] [--force] [--url <manifest_url>]',
  'd4u skill list',
  'd4u skill sync [--target <dir>]',
  'd4u login [--url <api_url>] [--no-open]',
  'd4u logout',
  'd4u config set --url <api_url>',
  'd4u config show',
  'd4u whoami',
  'd4u media compress <inputs...> --profile catalog|reviews|daily [--slot cover|detail] [--out <dir>] [--recursive] [--force] [--dry-run]',
  'd4u media compress --manifest <product.json|review.json|daily.json> [--profile <name>] [--out <dir>] [--force] [--dry-run]',
  'd4u product list [--q <text> | --search <text>] [--category <id-or-handle>] [--status <status>] [--limit <n>] [--offset <n>]',
  'd4u product get <id-or-handle> (management aliases: d4u catalog get/list --management)',
  'd4u category list [--q <text>] [--parent <id-or-handle>] [--tree] [--limit <n>] [--offset <n>]',
  'd4u category get <id-or-handle>',
  'd4u banner list [--json]',
  'd4u banner upload [--pc-file <path>] [--mobile-file <path>] [--video-file <path>] [--pc-video-file <path>] [--mobile-video-file <path>] [--no-compress] [--dry-run]',
  'd4u banner add | update <id> [--pc-file <path> | --pc-image <https-url>] [--mobile-file <path> | --mobile-image <https-url>] [--video-file <path> | --video <https-url>] [--pc-video-file <path> | --pc-video <https-url>] [--mobile-video-file <path> | --mobile-video <https-url>] [--no-compress] [--link <url>] [--click-action link|contact_menu|none] [--alt <text>] [--eyebrow <text>] [--title <text>] [--subtitle <text>] [--cta <text>] [--enabled true|false] [--live-sale true|false] [--position <n>] [--starts-at <time>] [--ends-at <time>] [--revision <hash>] [--dry-run]',
  'Banner files: WebP q82 (PC 2048px, mobile 1200px), GIF passthrough, 10 MiB max. --no-compress skips image encoding. Videos use ffmpeg H.264/AAC MP4 up to 50 MiB. With files, --dry-run is offline.',
  'd4u banner schedule <id> [--starts-at <iso-or-beijing> | --clear-start] [--ends-at <iso-or-beijing> | --clear-end] [--dry-run]',
  'd4u banner enable|disable|remove <id> | reorder <id1,id2,...> [--revision <hash>] [--dry-run]',
  'd4u category schema',
  'd4u category media upload <file> --category <handle> --slot banner-desktop|banner-mobile|banner-video-desktop|banner-video-mobile [--dry-run]',
  'd4u category update <handle> [--name <text>] [--seo-description <text>] [--active true|false] [--draft-id <id> --revision <n>] [--dry-run]',
  'd4u category page init <handle> [--from live|default|version:<v>] --out <file>',
  'd4u category page get <handle> [--source live|draft] [--draft-id <id>]',
  'd4u category page validate <file> --category <handle>',
  'd4u category page draft <handle> --file <file> [--draft-id <id> --revision <n>] [--watch] [--dry-run]',
  'd4u category page diff <handle> --draft-id <id>',
  'd4u category page revoke <draft-id> [--category <handle>]',
  'd4u category page history <handle> [--limit <n>]',
  'd4u category page publish <handle> --draft-id <id> --revision <n> --expected-live-version none|<n> [--summary <text>] --dry-run|--confirm-publish',
  'd4u category page rollback <handle> --version <n> [--restore-entity] [--summary <text>] --dry-run|--confirm-publish',
  'd4u category page reset <handle> [--summary <text>] --dry-run|--confirm-publish',
  'd4u category page revalidate <handle>',
  'd4u catalog taxonomy',
  'd4u catalog validate <path> [--offline]',
  'd4u catalog push <path> [--dry-run] [--require-prebuilt | --force-compress] [--concurrency 4]',
  'd4u catalog status [handles...] [--from <file>]',
  'd4u catalog publish [handles...] [--from <file>] [--yes]',
  'd4u reviews validate <path> [--offline] [--source-platform <platform>]',
  'd4u reviews push <path> [--dry-run] [--require-prebuilt | --force-compress] [--concurrency 1..32] [--source-platform <platform>]',
  'd4u review get <id> (aliases: d4u reviews get/list, d4u customer-say get/list)',
  'd4u review list [--rating <1..5>] [--status pending|approved|spam|trash] [--q <text>] [--limit <n>] [--offset <n>]',
  'd4u reviews status [ids...] [--from <file>]',
  'd4u reviews policy [--from <policy.json> --yes]',
  'd4u reviews approve [ids...] [--from <file>] [--yes]',
  'd4u reviews hide [ids...] [--from <file>] [--yes]',
  'd4u reviews trash [ids...] [--from <file>] [--yes]',
  'd4u daily validate <path> [--offline]',
  'd4u daily push <path> [--dry-run] [--require-prebuilt | --force-compress] [--concurrency 1..32]',
  'd4u daily get <id>',
  'd4u daily list [--status all|draft|published] [--q <text>] [--limit <n>] [--offset <n>]',
  'd4u daily status [ids...] [--from <file>]',
  'd4u daily publish [ids...] [--from <file>] [--yes]',
  'd4u daily unpublish [ids...] [--from <file>] [--yes]',
  'All commands support --json.',
]

// Keep parseArgs failures machine-readable even before command dispatch.
const raw = process.argv.slice(2).filter(arg => arg !== '--json')
const inquiryMode = raw[0]==='tracking' && ['summary','preview'].includes(raw[1])
const payMode = raw[0] === 'pay'
let landingMode = ['landing','storefront'].includes(raw[0]) || Object.hasOwn(landingFlags, raw.slice(0,2).join(' '))

async function main() {
  if (process.argv.length === 3 && process.argv[2] === '--notify-update') return notifyUpdate().catch(() => {})
  if (raw[0]==='tracking' && raw.some(arg=>/^--(?:token|secret)(?:=|$)/.test(arg)))
    throw Error('Credentials must be entered privately or via --stdin')
  if (inquiryMode) {
    const flags = raw.filter(arg=>arg.startsWith('--')).map(arg=>arg.split('=')[0])
    if (flags.length!==new Set(flags).size || flags.includes('--version') || raw.includes('-v')) throw Error('UNSUPPORTED_FILTER')
  }
  const { values, positionals: [command, ...args] } = parseArgs({
    allowPositionals: true,
    args: ['category page rollback','tracking rules rollback'].includes(raw.slice(0,3).join(' ')) || ['stories rollback','pins rollback'].includes(raw.slice(0,2).join(' '))
      ? process.argv.slice(2).map(arg => arg.replace(/^--version(?==|$)/,'--release-version')) : process.argv.slice(2),
    options: {
      'pc-image':{type:'string'}, 'mobile-image':{type:'string'}, image:{type:'string'},
      'pc-file':{type:'string'}, 'mobile-file':{type:'string'}, 'video-file':{type:'string'},
      'pc-video-file':{type:'string'}, 'mobile-video-file':{type:'string'},
      'pc-video':{type:'string'}, 'mobile-video':{type:'string'}, link:{type:'string'},
      'click-action':{type:'string'}, alt:{type:'string'}, eyebrow:{type:'string'}, subtitle:{type:'string'},
      cta:{type:'string'}, enabled:{type:'string'}, 'live-sale':{type:'string'}, position:{type:'string'},
      'starts-at':{type:'string'}, 'ends-at':{type:'string'}, 'clear-start':{type:'boolean'}, 'clear-end':{type:'boolean'},
      'public-json':{type:'string'}, mode:{type:'string'}, engine:{type:'string'}, 'test-code':{type:'string'},
      platform:{type:'string'}, 'include-custom':{type:'boolean'},
      'expected-version':{type:'string'}, 'confirm-production':{type:'boolean'}, stdin:{type:'boolean'},
      state:{type:'string'}, 'rule-id':{type:'string'}, hours:{type:'string'}, note:{type:'string'},
      'utm-campaign':{type:'string'}, 'ad-id':{type:'string'}, 'campaign-id':{type:'string'},
      environment:{type:'string'}, until:{type:'string'}, account:{type:'string'}, ads:{type:'string'},
      'landing-page':{type:'string'}, component:{type:'string'}, 'group-by':{type:'string'},
      event:{type:'string'},channel:{type:'string'},
      placement:{type:'string'}, draft:{type:'boolean'}, video:{type:'string'}, poster:{type:'string'},
      id:{type:'string'}, 'no-compress':{type:'boolean'}, publish:{type:'boolean'}, 'idempotency-key':{type:'string'},
      'expected-revision':{type:'string'},
      name: { type: 'string' }, 'seo-description': { type: 'string' }, active: { type: 'string' },
      'confirm-publish': { type: 'boolean' }, 'expected-live-version': { type: 'string' },
      'restore-entity': { type: 'boolean' }, 'release-version': { type: 'string' }, summary: { type: 'string' },
      file: { type: 'string' }, source: { type: 'string' },
      ids: { type: 'string' }, handles: { type: 'string' }, sort: { type: 'string' },
      'category-id': { type: 'string' }, 'category-handle': { type: 'string' },
      'tag-ids': { type: 'string' }, 'collection-id': { type: 'string' }, 'new-arrivals': { type: 'boolean' },
      management: { type: 'boolean' }, watch: { type: 'boolean' }, 'draft-id': { type: 'string' }, revision: { type: 'string' },
      json: { type: 'boolean' }, help: { type: 'boolean', short: 'h' },
      version: { type: 'boolean', short: 'v' }, target: { type: 'string' },
      check: { type: 'boolean' }, force: { type: 'boolean' },
      url: { type: 'string' }, 'no-open': { type: 'boolean' }, offline: { type: 'boolean' },
      search: { type: 'string' }, category: { type: 'string' }, parent: { type: 'string' },
      tree: { type: 'boolean' }, rating: { type: 'string' },
      status: { type: 'string' }, q: { type: 'string' }, limit: { type: 'string' }, offset: { type: 'string' },
      profile: { type: 'string' }, slot: { type: 'string' }, out: { type: 'string' },
      recursive: { type: 'boolean' }, manifest: { type: 'string' },
      'require-prebuilt': { type: 'boolean' }, 'force-compress': { type: 'boolean' },
      'source-platform': { type: 'string' },
      'dry-run': { type: 'boolean' }, concurrency: { type: 'string' }, from: { type: 'string' }, yes: { type: 'boolean' },
      template: { type: 'string' }, preset: { type: 'string' }, confirm: { type: 'boolean' }, to: { type: 'string' }, 'static-only': { type: 'boolean' },
      title: { type: 'string' }, amount: { type: 'string' }, email: { type: 'string' },
      short: { type: 'boolean' }, 'no-short': { type: 'boolean' },
    },
  })
  if (values.version) return output({ version }, () => console.log(version))
  if (!command || values.help) return output({ usage }, () => console.log(usage.join('\n')))
  const pushFlags = ['dry-run','concurrency','force-compress','require-prebuilt']
  const allowed: Record<string, string[]> = {
    ...payFlags, ...feedFlags, ...trackingFlags, ...pinsFlags, ...storiesFlags, ...bannerFlags, ...categoryFlags, ...landingFlags, ...lpFlags, version: [], upgrade: ['url', 'check', 'force'], 'skill list': [], 'skill sync': ['target'],
    'config set': ['url'], 'config show': [], whoami: [], login: ['url','no-open'], logout: [],
    'media compress': ['profile','slot','out','recursive','manifest','force','dry-run'],
    'reviews policy': ['from', 'yes'],
    'catalog validate': ['offline'], 'catalog push': pushFlags,
    'catalog taxonomy': [], 'catalog publish': ['from','yes'], 'catalog status': ['from'],
  }
  for (const domain of ['reviews', 'daily']) {
    const source = domain === 'reviews' ? ['source-platform'] : []
    allowed[domain + ' validate'] = ['offline', ...source]
    allowed[domain + ' push'] = [...pushFlags, ...source]
    allowed[domain + ' status'] = ['from']
    for (const action of domain === 'reviews' ? ['approve','hide','trash'] : ['publish','unpublish'])
      allowed[domain + ' ' + action] = ['from','yes']
  }
  const domains = ['banner','pay','feeds','tracking','pins','stories','storefront','landing','lp',...Object.keys(readFilters)]
  // Explicit management filters and native product IDs keep the 0.5.1 aliases.
  // Unqualified catalog reads use public projections and never retry with a broader scope.
  const management = command === 'catalog' && (values.management ||
    (args[0] === 'list' && [values.search,values.status,values.category].some(v => v !== undefined)) ||
    (args[0] === 'get' && /^prod_[a-zA-Z0-9_-]+$/.test(args[1] ?? '')))
  for (const [domain,filters] of Object.entries(readFilters)) {
    if (domain === 'catalog' && !management) continue
    const extra = domain === 'catalog' ? ['management'] : []
    allowed[domain + ' list'] = ['q', 'limit', 'offset', ...filters, ...extra]
    allowed[domain + ' get'] = extra
  }
  const key = command === 'tracking' ? 'tracking '+args.slice(0,['test-event','replay','schema','audit','summary','preview'].includes(args[0]) ? 1 : 2).join(' ')
    : command === 'stories' && args[0] === 'media' ? 'stories '+args.slice(0,2).join(' ')
    : command === 'category' && ['page','media'].includes(args[0]) ? 'category '+args.slice(0,2).join(' ')
    : command === 'lp' && args[0] === 'block' ? 'lp ' + args.slice(0, 2).join(' ')
    : ['config', ...domains, 'skill', 'media'].includes(command) ? command + ' ' + args[0] : command
  landingMode = !management && Object.hasOwn(landingFlags, key)
  if (!Object.hasOwn(allowed, key)) throw new Error('Unknown command. Run d4u --help')
  setCommand(key)
  for (const flag of Object.keys(values)) {
    if (flag !== 'json' && !allowed[key].includes(flag)) throw new Error('Unsupported flag for ' + key + ': --' + flag)
  }
  if (values['force-compress'] && values['require-prebuilt'])
    throw new Error('--force-compress and --require-prebuilt are mutually exclusive')
  if (command === 'media') return compress(args.slice(1), values)
  if (!domains.includes(command) && args.length !== (key === command ? 0 : 1))
    throw new Error('Unexpected arguments. Run d4u --help')
  if (command === 'version') return output({ version }, () => console.log(version))
  if (command === 'upgrade') return upgrade(values)
  if (key==='tracking preview') return trackingCommand(key,args.slice(1),values)
  if ([...domains.filter(d => d !== 'lp'), 'whoami', 'login'].includes(command)) enforceCachedMinimum(values.url)
  if (!landingMode && Object.hasOwn(readFilters, command) && ['list', 'get'].includes(args[0]))
    return readCommand(command, args, values)
  if (!asJson && !values.offline && !values['dry-run'] && process.stderr.isTTY) scheduleUpdateCheck()
  if (command === 'pay') return payCommand(args[0], args.slice(1), values)
  if (command === 'feeds') return feedsCommand(args[0],args.slice(1),values)
  if (command === 'tracking') return trackingCommand(key,args.slice(key.split(' ').length-1),values)
  if (command === 'pins') return pinsCommand(args[0],args.slice(1),values)
  if (command === 'stories') return storiesCommand(key,args.slice(key.split(' ').length-1),values)
  if (command === 'banner') return bannerCommand(args[0], args.slice(1), values)
  if (command === 'category') return categoryCommand(key,args.slice(key.split(' ').length-1),values)
  if (command === 'lp') return lpCommand(key.slice(3), args.slice(key.split(' ').length - 1), values)
  if (landingMode) return landingCommand(key, args.slice(1), values)
  if (command === 'skill') return args[0] === 'list' ? skillList() : skillSync(values.target)
  if (command === 'daily' || command === 'reviews') return content(command, args, values)
  if (command === 'catalog') return catalog(args, values)
  if (command === 'login') return login(values.url, values['no-open'])
  if (command === 'logout') return logout()
  if (command === 'whoami') return whoami()
  if (args[0] === 'set') configure(values.url)
  showConfig()
}

main().catch(error => {
  if (payMode) {
    handlePayModeError(error)
    return
  }
  if (inquiryMode) {
    process.exitCode = error instanceof UpgradeRequired ? 42 : 1
    const code = raw[1]==='preview' ? 'INVALID_PREVIEW' : error instanceof UpgradeRequired ? 'CLI_UPGRADE_REQUIRED' :
      !(error instanceof ApiError) ? 'UNSUPPORTED_FILTER' : error.status===403 ? 'FORBIDDEN' :
      error.status===401 ? 'AUTH_REQUIRED' : error.status===400 ?
        (error.details.code==='SUMMARY_LIMIT' ? 'SUMMARY_LIMIT':'UNSUPPORTED_FILTER') : 'SUMMARY_UNAVAILABLE'
    if (asJson) output({code})
    else console.error(code)
    return
  }
  if (landingMode) {
    process.exitCode = error instanceof UpgradeRequired ? 42 : 1
    const details = { ...(process.argv.includes('--watch') && { event: 'error' }), ...landingError(error) }
    if (asJson) output(details)
    else console.error(JSON.stringify(details))
    return
  }
  if (error instanceof UpgradeRequired) {
    process.exitCode = 42
    if (asJson) console.log(JSON.stringify(error.details))
    else console.error(error.message)
    return
  }
  if (error instanceof LpCommandError) {
    process.exitCode = 1
    if (asJson) console.log(JSON.stringify({ code: error.code, error: error.message, ...error.details }))
    else {
      console.error(`[${error.code}] ${error.message}`)
      if (typeof error.details.preview_url === 'string') console.error(`Preview URL: ${error.details.preview_url}`)
      if (typeof error.details.human_command === 'string') console.error(`Human command: ${error.details.human_command}`)
    }
    return
  }
  process.exitCode = 1
  if (asJson && (['banner','category','stories','pins'].includes(raw[0]) ||
    (raw[0]==='tracking' && ['rules','schema','audit'].includes(raw[1]))) && error instanceof ApiError)
    console.log(JSON.stringify({ ...error.details,status:error.status,error:error.message }))
  else if (asJson) console.log(JSON.stringify({ error: error.message }))
  else console.error(error.message)
})
