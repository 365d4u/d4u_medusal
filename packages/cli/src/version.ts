import { rmSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { CATALOG_CLI_VERSION_HEADER, compareSemver, isCatalogCliVersion } from '../../contracts/src/catalog-cli'

export const version: string = require('../package.json').version
export const cliHeaders = { [CATALOG_CLI_VERSION_HEADER]: version, 'User-Agent': 'd4u-cli/' + version }
export const updateCache = join(homedir(), '.d4u', 'update-check.json')

export function requiresUpgrade(min: unknown) {
  return isCatalogCliVersion(min) && compareSemver(version, min) < 0
}

export class UpgradeRequired extends Error {
  readonly details
  constructor(min: unknown, latest: unknown, reason?: unknown) {
    const minimum = isCatalogCliVersion(min) ? min : null
    const release = isCatalogCliVersion(latest) && compareSemver(latest, minimum) >= 0 ? latest : minimum
    const note = typeof reason === 'string' && reason ? '（' + reason + '）' : ''
    super('[强制升级] 当前 d4u v' + version + (minimum ? ' 低于最低要求 v' + minimum : ' 需要升级') +
      note + '。请先运行: d4u upgrade')
    this.details = {
      code: 'CLI_UPGRADE_REQUIRED', current_version: version, min_version: minimum, latest_version: release,
      upgrade_command: 'd4u upgrade', message: this.message,
    }
  }
}

// An API decision supersedes the cached manifest, even on an otherwise successful response.
export function checkApiVersion(response: Response, body: { code?: string; min_version?: string;
  latest_version?: string; upgrade_message?: string } | null) {
  const required = response.status === 426 || body?.code === 'CLI_UPGRADE_REQUIRED'
  const min = (required && body?.min_version) || response.headers.get('x-d4u-cli-min-version')
  if (!required && !requiresUpgrade(min)) return
  try { rmSync(updateCache, { force: true }) } catch { /* A read-only cache cannot waive the upgrade. */ }
  throw new UpgradeRequired(min, body?.latest_version ?? response.headers.get('x-d4u-cli-latest-version'), body?.upgrade_message)
}
