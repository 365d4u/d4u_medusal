#!/usr/bin/env node
import { parseArgs } from 'node:util'
import { asJson, configure, logout, output, showConfig } from './runtime'
import { login, whoami } from './commands/iam'
import { content } from './commands/content'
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
  'd4u catalog taxonomy',
  'd4u catalog validate <path> [--offline]',
  'd4u catalog push <path> [--dry-run] [--concurrency 4]',
  'd4u catalog status [handles...] [--from <file>]',
  'd4u catalog publish [handles...] [--from <file>] [--yes]',
  'd4u reviews validate <path> [--offline] [--source-platform <platform>]',
  'd4u reviews push <path> [--dry-run] [--concurrency 1..32] [--source-platform <platform>]',
  'd4u reviews list [--status pending|approved|spam|trash] [--q <text>] [--limit <n>] [--offset <n>]',
  'd4u reviews status [ids...] [--from <file>]',
  'd4u reviews approve [ids...] [--from <file>] [--yes]',
  'd4u reviews hide [ids...] [--from <file>] [--yes]',
  'd4u reviews trash [ids...] [--from <file>] [--yes]',
  'd4u daily validate <path> [--offline]',
  'd4u daily push <path> [--dry-run] [--concurrency 1..32]',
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
      status: { type: 'string' }, q: { type: 'string' }, limit: { type: 'string' }, offset: { type: 'string' },
      'source-platform': { type: 'string' },
      'dry-run': { type: 'boolean' }, concurrency: { type: 'string' }, from: { type: 'string' }, yes: { type: 'boolean' },
    },
  })
  if (values.version) return output({ version }, () => console.log(version))
  if (!command || values.help) return output({ usage }, () => console.log(usage.join('\n')))
  const allowed: Record<string, string[]> = {
    version: [], upgrade: ['url', 'check', 'force'], 'skill sync': ['target'],
    'config set': ['url'], 'config show': [], whoami: [], login: ['url','no-open'], logout: [],
    'catalog validate': ['offline'], 'catalog push': ['dry-run','concurrency'],
    'catalog taxonomy': [], 'catalog publish': ['from','yes'], 'catalog status': ['from'],
  }
  for (const domain of ['reviews', 'daily']) {
    const source = domain === 'reviews' ? ['source-platform'] : []
    allowed[domain + ' validate'] = ['offline', ...source]
    allowed[domain + ' push'] = ['dry-run', 'concurrency', ...source]
    allowed[domain + ' list'] = ['status', 'q', 'limit', 'offset']
    allowed[domain + ' status'] = ['from']
    for (const action of domain === 'reviews' ? ['approve','hide','trash'] : ['publish','unpublish'])
      allowed[domain + ' ' + action] = ['from','yes']
  }
  const domains = ['catalog', 'reviews', 'daily']
  const key = ['config', ...domains, 'skill'].includes(command) ? command + ' ' + args[0] : command
  if (!Object.hasOwn(allowed, key)) throw new Error('Unknown command. Run d4u --help')
  for (const flag of Object.keys(values)) {
    if (flag !== 'json' && !allowed[key].includes(flag)) throw new Error('Unsupported flag for ' + key + ': --' + flag)
  }
  if (!domains.includes(command) && args.length !== (key === command ? 0 : 1))
    throw new Error('Unexpected arguments. Run d4u --help')
  if (command === 'version') return output({ version }, () => console.log(version))
  if (command === 'upgrade') return upgrade(values)
  if ([...domains, 'whoami', 'login'].includes(command)) enforceCachedMinimum(values.url)
  if (!asJson && !values.offline && process.stderr.isTTY) scheduleUpdateCheck()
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
