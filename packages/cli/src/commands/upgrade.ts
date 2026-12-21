import { execFileSync, spawn } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'
import { downloadRelease, isNewer, manifestUrl, readManifest, type Manifest } from '../distribution'
import { apiUrl, asJson, output, readJson, saveJson } from '../runtime'
import { requiresUpgrade, updateCache, UpgradeRequired, version } from '../version'
import { printSkills, type SyncedSkill } from './skill'

function configuredManifest() {
  return manifestUrl(process.env.D4U_CLI_DIST_URL || apiUrl() + '/cli')
}

function remember(manifest: Manifest) {
  const policy = {
    latest_version: manifest.version, min_version: manifest.min_version ?? null,
    upgrade_message: manifest.upgrade_message ?? null,
  }
  try {
    mkdirSync(join(homedir(), '.d4u'), { recursive: true, mode: 0o700 })
    saveJson(updateCache, { api_url: apiUrl(), checked_at: Date.now(), ...policy })
  } catch { /* Upgrades must work even with a read-only home. */ }
  return policy
}

export function enforceCachedMinimum(override?: string) {
  let policy
  try { policy = readJson(updateCache) } catch { return }
  if (policy?.api_url && policy.api_url !== apiUrl(override)) return
  if (requiresUpgrade(policy?.min_version))
    throw new UpgradeRequired(policy.min_version, policy.latest_version, policy.upgrade_message)
}

export async function upgrade(flags: { check?: boolean; force?: boolean; url?: string }) {
  const manifest = await readManifest(flags.url ?? configuredManifest())
  const latest = manifest.version
  const update_available = isNewer(latest, version)
  const force_upgrade = requiresUpgrade(manifest.min_version)
  const status = { current_version: version, ...remember(manifest), update_available, force_upgrade }
  if (flags.check || (!update_available && !flags.force)) {
    return output(status, () => {
      console.log('当前版本 v' + version + '，最新版本 v' + latest)
      if (force_upgrade) console.log(new UpgradeRequired(manifest.min_version, latest, manifest.upgrade_message).message)
      else if (flags.check) console.log(update_available ? '有新版本可用' : '无需更新')
      else console.log('已是最新版。运行 d4u upgrade --force 可重装并自动同步 Codex Skills。')
    })
  }

  const dir = mkdtempSync(join(tmpdir(), 'd4u-upgrade-'))
  try {
    const file = join(dir, 'release.tgz')
    await downloadRelease(manifest, file)
    const windows = process.platform === 'win32'
    // Keep the Windows command line constant, including when the temp path contains spaces.
    const stdio = asJson ? 'pipe' : 'inherit'
    if (windows) execFileSync('cmd.exe', ['/d', '/c', 'npm.cmd install -g .\\release.tgz'], { cwd: dir, stdio })
    else execFileSync('npm', ['install', '-g', file], { stdio })

    // Run the newly installed CLI, so the skills and sync logic come from the new release.
    let skills: SyncedSkill[]
    try {
      const result = windows
        ? execFileSync('cmd.exe', ['/d', '/c', 'd4u.cmd skill sync --json'], { stdio: 'pipe' })
        : execFileSync('d4u', ['skill', 'sync', '--json'], { stdio: 'pipe' })
      skills = JSON.parse(result.toString()).skills
      if (!Array.isArray(skills)) throw new Error('Invalid skill sync response')
    } catch {
      throw new Error('d4u v' + latest + ' 已安装，技能同步失败。请检查 PATH 并重试 d4u skill sync')
    }
    output({ ...status, upgraded: true, skills }, () => {
      console.log('d4u v' + version + ' → v' + latest)
      printSkills(skills)
    })
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

function checkedRecently() {
  try {
    const cache = readJson(updateCache)
    if (cache.api_url && cache.api_url !== apiUrl()) return false
    const age = Date.now() - cache.checked_at
    return age >= 0 && age < 12 * 60 * 60 * 1000
  } catch { return false }
}

export function scheduleUpdateCheck() {
  try {
    const home = join(homedir(), '.d4u')
    if (checkedRecently()) return
    mkdirSync(home, { recursive: true, mode: 0o700 })
    // Claim this check across concurrent terminals. Cache failed attempts too.
    const lock = updateCache + '.lock'
    const previous = statSync(lock, { throwIfNoEntry: false })
    if (previous && Date.now() - previous.mtimeMs > 60000) rmSync(lock)
    writeFileSync(lock, '', { flag: 'wx', mode: 0o600 })
    try {
      if (checkedRecently()) return
      let previousPolicy
      try { previousPolicy = readJson(updateCache) } catch { /* First check. */ }
      const api_url = apiUrl()
      saveJson(updateCache, { ...(previousPolicy?.api_url === api_url && previousPolicy), api_url, checked_at: Date.now() })
    } finally {
      rmSync(lock, { force: true })
    }
    const child = spawn(process.execPath, [__filename, '--notify-update'], {
      detached: true, stdio: ['ignore', 'ignore', 'inherit'],
    })
    child.on('error', () => {}).unref()
  } catch { /* Advisory only. */ }
}

export async function notifyUpdate() {
  const claim = readJson(updateCache)
  const manifest = await readManifest(configuredManifest(), 1500)
  // A simultaneous 426 or explicit upgrade check invalidates this background result.
  if (claim.api_url !== apiUrl() || readJson(updateCache).checked_at !== claim.checked_at) return
  const { latest_version: latest, min_version, upgrade_message } = remember(manifest)
  if (requiresUpgrade(min_version))
    console.error(new UpgradeRequired(min_version, latest, upgrade_message).message)
  else if (isNewer(latest, version))
    console.error('新版本 d4u v' + latest + ' 已发布，运行 d4u upgrade 即可一键更新')
}
