#!/usr/bin/env node
import { parseArgs } from 'node:util'
import { asJson, configure, logout, output, showConfig } from './runtime'
import { login, whoami } from './commands/iam'
import { readCommand, readFilters } from './commands/read'
import { content } from './commands/content'
import { compress } from './commands/compress'
import { catalog } from './commands/catalog'
import { skillSync } from './commands/skill'
import { enforceCachedMinimum, notifyUpdate, scheduleUpdateCheck, upgrade } from './commands/upgrade'
import { UpgradeRequired, version } from './version'

const usage = [
  'd4u version | --version | -v',
  'd4u upgrade [--check] [--force] [--url <manifest_url>]',
  'd4u skill sync [--target <dir>]',
  'd4u login [--url <api_url>] [--no-open]',
  'd4u logout',
  'd4u config set --url <api_url>',
  'd4u config show',
  'd4u whoami',
  'd4u media compress <inputs...> --profile catalog|reviews|daily [--slot cover|detail] [--out <dir>] [--recursive] [--force] [--dry-run]',
  'd4u media compress --manifest <product.json|review.json|daily.json> [--profile <name>] [--out <dir>] [--force] [--dry-run]',
  'd4u product list [--q <text> | --search <text>] [--category <id-or-handle>] [--status <status>] [--limit <n>] [--offset <n>]',
  'd4u product get <id-or-handle> (alias: d4u catalog get/list)',
  'd4u category list [--q <text>] [--parent <id-or-handle>] [--tree] [--limit <n>] [--offset <n>]',
  'd4u category get <id-or-handle>',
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

async function main() {
  if (process.argv.length === 3 && process.argv[2] === '--notify-update') return notifyUpdate().catch(() => {})
  const { values, positionals: [command, ...args] } = parseArgs({
    allowPositionals: true,
    options: {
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
    },
  })
  if (values.version) return output({ version }, () => console.log(version))
  if (!command || values.help) return output({ usage }, () => console.log(usage.join('\n')))
  const pushFlags = ['dry-run','concurrency','force-compress','require-prebuilt']
  const allowed: Record<string, string[]> = {
    version: [], upgrade: ['url', 'check', 'force'], 'skill sync': ['target'],
    'config set': ['url'], 'config show': [], whoami: [], login: ['url','no-open'], logout: [],
    'media compress': ['profile','slot','out','recursive','manifest','force','dry-run'],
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
  const domains = Object.keys(readFilters)
  for (const domain of domains) {
    allowed[domain + ' list'] = ['q', 'limit', 'offset', ...readFilters[domain]]
    allowed[domain + ' get'] = []
  }
  const key = ['config', ...domains, 'skill', 'media'].includes(command) ? command + ' ' + args[0] : command
  if (!Object.hasOwn(allowed, key)) throw new Error('Unknown command. Run d4u --help')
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
  if ([...domains, 'whoami', 'login'].includes(command)) enforceCachedMinimum(values.url)
  if (domains.includes(command) && ['list', 'get'].includes(args[0]))
    return readCommand(command, args, values)
  if (!asJson && !values.offline && !values['dry-run'] && process.stderr.isTTY) scheduleUpdateCheck()
  if (command === 'skill') return skillSync(values.target)
  if (command === 'daily' || command === 'reviews') return content(command, args, values)
  if (command === 'catalog') return catalog(args, values)
  if (command === 'login') return login(values.url, values['no-open'])
  if (command === 'logout') return logout()
  if (command === 'whoami') return whoami()
  if (args[0] === 'set') configure(values.url)
  showConfig()
}

main().catch(error => {
  if (error instanceof UpgradeRequired) {
    process.exitCode = 42
    if (asJson) console.log(JSON.stringify(error.details))
    else console.error(error.message)
    return
  }
  process.exitCode = 1
  if (asJson) console.log(JSON.stringify({ error: error.message }))
  else console.error(error.message)
})
