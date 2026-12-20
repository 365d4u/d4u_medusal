import { execFileSync, spawn } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'
import { downloadRelease, isNewer, manifestUrl, readManifest } from '../distribution'
import { apiUrl, asJson, output, readJson, saveJson } from '../runtime'
import { printSkills, type SyncedSkill } from './skill'

export const version: string = require('../../package.json').version

function configuredManifest() {
  return manifestUrl(process.env.D4U_CLI_DIST_URL || apiUrl() + '/cli')
}

export async function upgrade(flags: { check?: boolean; force?: boolean; url?: string }) {
  const manifest = await readManifest(flags.url ?? configuredManifest())
  const latest = manifest.version
  const update_available = isNewer(latest, version)
  const status = { current: version, latest, update_available }
  if (flags.check || (!update_available && !flags.force)) {
    return output(status, () => {
      console.log('当前版本 v' + version + '，最新版本 v' + latest)
      if (flags.check) console.log(update_available ? '有新版本可用' : '无需更新')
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

function checkedRecently(file: string) {
  try {
    const age = Date.now() - readJson(file).checked_at
    return age >= 0 && age < 12 * 60 * 60 * 1000
  } catch { return false }
}

export function scheduleUpdateCheck() {
  try {
    const home = join(homedir(), '.d4u')
    const file = join(home, 'update-check.json')
    if (checkedRecently(file)) return
    mkdirSync(home, { recursive: true, mode: 0o700 })
    // Claim this check across concurrent terminals. Cache failed attempts too.
    const lock = file + '.lock'
    const previous = statSync(lock, { throwIfNoEntry: false })
    if (previous && Date.now() - previous.mtimeMs > 60000) rmSync(lock)
    writeFileSync(lock, '', { flag: 'wx', mode: 0o600 })
    try {
      if (checkedRecently(file)) return
      saveJson(file, { checked_at: Date.now() })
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
  const latest = (await readManifest(configuredManifest(), 1500)).version
  if (isNewer(latest, version))
    console.error('新版本 d4u v' + latest + ' 已发布，运行 d4u upgrade 即可一键更新')
}
