import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'
import { buildSync } from 'esbuild'

const scripts = dirname(fileURLToPath(import.meta.url))
const root = dirname(scripts)
const { version, min_version: defaultMinimum } = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'))
const { values } = parseArgs({ options: {
  'base-url': { type: 'string', default: 'https://madmin.365d4u.com/cli' },
  'out-dir': { type: 'string', default: join(root, '../../artifacts/cli-dist') },
  'min-version': { type: 'string', default: defaultMinimum },
  'upgrade-message': { type: 'string', default: 'v0.16.0 新增 d4u pay 手工收款账单全流程（create/list/get/link/resend/void）及 d4u-pay Skill。' },
} })
const url = new URL(values['base-url'])
const local = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)
if ((url.protocol !== 'https:' && !(local && url.protocol === 'http:')) ||
    url.username || url.password || url.search || url.hash)
  throw new Error('Use an HTTPS distribution base URL, or localhost for testing')
const base = url.href.replace(/\/+$/, '').replaceAll("'", '%27')
const out = resolve(values['out-dir'])
const releases = join(out, 'releases')
const min_version = values['min-version']
if (!/^(?:0|[1-9]\d*)(?:\.(?:0|[1-9]\d*)){2}$/.test(min_version) ||
    min_version.localeCompare(version, 'en', { numeric: true }) > 0)
  throw new Error('--min-version must be a stable SemVer no higher than ' + version)
const tarball = 'releases/365d4u-cli-' + version + '.tgz'

function npm(...args) {
  const cli = process.env.npm_execpath
  const options = { cwd: root, stdio: 'inherit' }
  if (cli) execFileSync(process.execPath, [cli, ...args], options)
  else execFileSync('npm', args, options)
}

npm('run', 'build')
mkdirSync(releases, { recursive: true })
const stage = mkdtempSync(join(releases, '.pack-'))
const hash = file => createHash('sha256').update(readFileSync(file)).digest('hex')
try {
  // Ship the quick start and all operational Skills. Keep contributor and backend setup in the repo.
  const pkg = join(stage, 'package')
  mkdirSync(pkg)
  for (const entry of ['dist', 'skills', 'examples', 'package.json'])
    cpSync(join(root, entry), join(pkg, entry), { recursive: true })
  if (!existsSync(join(pkg, 'skills/d4u-banner/SKILL.md'))) throw new Error('Missing d4u-banner Skill')
  if (!existsSync(join(pkg, 'skills/d4u-stories/SKILL.md'))) throw new Error('Missing d4u-stories Skill')
  if (!existsSync(join(pkg, 'skills/d4u-pins/SKILL.md'))) throw new Error('Missing d4u-pins Skill')
  if (!existsSync(join(pkg, 'skills/d4u-tracking/SKILL.md'))) throw new Error('Missing d4u-tracking Skill')
  if (!existsSync(join(pkg, 'skills/d4u-feeds/SKILL.md'))) throw new Error('Missing d4u-feeds Skill')
  if (!existsSync(join(pkg, 'skills/d4u-lp/SKILL.md'))) throw new Error('Missing d4u-lp Skill')
  if (!existsSync(join(pkg, 'skills/d4u-lp-block/SKILL.md'))) throw new Error('Missing d4u-lp-block Skill')
  if (!existsSync(join(pkg, 'skills/d4u-pay/SKILL.md'))) throw new Error('Missing d4u-pay Skill')
  const readme = readFileSync(join(root, 'README.md'), 'utf8').replaceAll('\r\n', '\n').split(/^## /m)
  writeFileSync(join(pkg, 'README.md'), readme.filter((part, i) =>
    !i || /^(收款账单|埋点规则|Pins|Stories|分类页|一分钟上手|升级与 Codex Skills)\n/.test(part)).join('## '))
  npm('pack', pkg, '--ignore-scripts', '--pack-destination', stage)
  const packed = join(stage, '365d4u-cli-' + version + '.tgz')
  const sha256 = hash(packed)
  const dest = join(out, tarball)
  if (!existsSync(dest)) renameSync(packed, dest)
  else if (hash(dest) !== sha256) throw new Error('Release already exists with different content: ' + tarball)

  // Inline the same downloader as "upgrade" so each installer needs only Node and npm.
  const download = buildSync({
    bundle: true, minify: true, platform: 'node', target: 'node22', write: false,
    stdin: { resolveDir: root, contents: `
      import { manifestUrl, readManifest, downloadRelease } from './src/distribution'
      const [base, file] = process.argv.slice(-2)
      readManifest(manifestUrl(base)).then(async manifest => {
        await downloadRelease(manifest, file)
        console.log('Verified d4u v' + manifest.version + ' (SHA-256)')
      }).catch(error => {
        console.error(error.message)
        process.exitCode = 1
      })
    ` },
  }).outputFiles[0].text.trim()

  for (const name of ['install.sh', 'install.ps1']) {
    const sh = name === 'install.sh'
    const code = sh ? download.replaceAll("'", "'\\''") : download
    const template = readFileSync(join(scripts, name), 'utf8')
    const script = template.replace('__BASE_URL__', () => base).replace('__DOWNLOAD__', () => code)
    writeFileSync(join(out, name), script, { mode: sh ? 0o755 : 0o644 })
  }
  const manifest = {
    version, min_version, upgrade_message: values['upgrade-message'],
    tarball, tarball_url: base + '/' + tarball, sha256,
    min_node: 22, published_at: new Date().toISOString(),
  }
  writeFileSync(join(out, 'manifest.json'), JSON.stringify(manifest, null, 2) + '\n')
  console.log('Built ' + out + '\n' + sha256 + '  ' + tarball)
} finally {
  rmSync(stage, { recursive: true, force: true })
}
