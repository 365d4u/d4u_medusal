#!/usr/bin/env node
import { parseArgs } from 'node:util'
import { api, asJson, configure, output, showConfig } from './runtime'
import { catalog } from './commands/catalog'

const usage = [
  'd4u config set --url <api_url> --token <token>',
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
      url: { type: 'string' }, token: { type: 'string' }, offline: { type: 'boolean' },
      'dry-run': { type: 'boolean' }, concurrency: { type: 'string' }, from: { type: 'string' }, yes: { type: 'boolean' },
    },
  })
  if (!command || values.help) return output({ usage }, () => console.log(usage.join('\n')))
  const allowed: Record<string, string[]> = {
    'config set': ['url','token'], 'config show': [], whoami: [],
    'catalog validate': ['offline'], 'catalog push': ['dry-run','concurrency'],
    'catalog taxonomy': [], 'catalog publish': ['from','yes'], 'catalog status': ['from'],
  }
  const key = command === 'whoami' ? command : command + ' ' + args[0]
  if (!Object.hasOwn(allowed, key)) throw new Error('Unknown command. Run d4u --help')
  for (const flag of Object.keys(values)) {
    if (flag !== 'json' && !allowed[key].includes(flag)) throw new Error('Unsupported flag for ' + key + ': --' + flag)
  }
  if (command === 'catalog') return catalog(args, values)
  if (command === 'whoami') return output(await api().request('whoami'))
  if (args[0] === 'set') configure(values.url, values.token)
  showConfig()
}

main().catch(error => {
  process.exitCode = 1
  if (asJson) console.log(JSON.stringify({ error: error.message }))
  else console.error(error.message)
})
