#!/usr/bin/env node
import { parseArgs } from 'node:util'
import { asJson, configure, logout, output, showConfig } from './runtime'
import { login, whoami } from './commands/iam'
import { catalog } from './commands/catalog'

const usage = [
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
  'All commands support --json.',
]

async function main() {
  const { values, positionals: [command, ...args] } = parseArgs({
    allowPositionals: true,
    options: {
      json: { type: 'boolean' }, help: { type: 'boolean', short: 'h' },
      url: { type: 'string' }, 'no-open': { type: 'boolean' }, offline: { type: 'boolean' },
      'dry-run': { type: 'boolean' }, concurrency: { type: 'string' }, from: { type: 'string' }, yes: { type: 'boolean' },
    },
  })
  if (!command || values.help) return output({ usage }, () => console.log(usage.join('\n')))
  const allowed: Record<string, string[]> = {
    'config set': ['url'], 'config show': [], whoami: [], login: ['url','no-open'], logout: [],
    'catalog validate': ['offline'], 'catalog push': ['dry-run','concurrency'],
    'catalog taxonomy': [], 'catalog publish': ['from','yes'], 'catalog status': ['from'],
  }
  const key = ['config', 'catalog'].includes(command) ? command + ' ' + args[0] : command
  if (!Object.hasOwn(allowed, key)) throw new Error('Unknown command. Run d4u --help')
  for (const flag of Object.keys(values)) {
    if (flag !== 'json' && !allowed[key].includes(flag)) throw new Error('Unsupported flag for ' + key + ': --' + flag)
  }
  if (command === 'catalog') return catalog(args, values)
  if (args.length !== (command === 'config' ? 1 : 0)) throw new Error('Unexpected arguments. Run d4u --help')
  if (command === 'login') return login(values.url, values['no-open'])
  if (command === 'logout') return logout()
  if (command === 'whoami') return whoami()
  if (args[0] === 'set') configure(values.url)
  showConfig()
}

main().catch(error => {
  process.exitCode = 1
  if (asJson) console.log(JSON.stringify({ error: error.message }))
  else console.error(error.message)
})
