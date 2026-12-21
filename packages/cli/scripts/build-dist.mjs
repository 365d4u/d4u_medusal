import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'
import { buildSync } from 'esbuild'

const scripts = dirname(fileURLToPath(import.meta.url))
const root = dirname(scripts)
const { values } = parseArgs({ options: {
  'base-url': { type: 'string', default: 'https://madmin.365d4u.com/cli' },
  'out-dir': { type: 'string', default: join(root, '../../artifacts/cli-dist') },
  'min-version': { type: 'string', default: '0.3.0' },
  'upgrade-message': { type: 'string', default: 'v0.5.0 新增 d4u media compress 独立离线预压缩，上传免二次压缩，支持 --require-prebuilt。' },
} })
const url = new URL(values['base-url'])
const local = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)
if ((url.protocol !== 'https:' && !(local && url.protocol === 'http:')) ||
    url.username || url.password || url.search || url.hash)
  throw new Error('Use an HTTPS distribution base URL, or localhost for testing')
const base = url.href.replace(/\/+$/, '').replaceAll("'", '%27')
const out = resolve(values['out-dir'])
const releases = join(out, 'releases')
const { version } = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'))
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
  npm('pack', '--ignore-scripts', '--pack-destination', stage)
  const packed = join(stage, '365d4u-cli-' + version + '.tgz')
  const sha256 = hash(packed)
  const dest = join(out, tarball)
  if (!existsSync(dest)) renameSync(packed, dest)
  else if (hash(dest) !== sha256) throw new Error('Release already exists with different content: ' + tarball)

  // Inline the same downloader as "upgrade" so each installer needs only Node and npm.
  const download = buildSync({
    bundle: true, platform: 'node', target: 'node22', write: false,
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
