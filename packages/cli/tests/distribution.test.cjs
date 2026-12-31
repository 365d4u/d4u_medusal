const assert = require('node:assert/strict')
const { test } = require('node:test')
const { execFile } = require('node:child_process')
const { createHash } = require('node:crypto')
const { once } = require('node:events')
const fs = require('node:fs')
const http = require('node:http')
const { tmpdir } = require('node:os')
const { delimiter, join } = require('node:path')
const { promisify } = require('node:util')

const exec = promisify(execFile)
const binary = join(__dirname, '../dist/bin.js')
const sha256 = bytes => createHash('sha256').update(bytes).digest('hex')
const posix = { skip: process.platform === 'win32' }

function workspace(t) {
  const home = fs.mkdtempSync(join(tmpdir(), 'd4u-dist-'))
  t.after(() => fs.rmSync(home, { recursive: true, force: true }))
  const temp = join(home, 'temp dir')
  fs.mkdirSync(temp)
  const env = {
    ...process.env, HOME: home, USERPROFILE: home, TEMP: temp, TMPDIR: temp,
    D4U_CLI_DIST_URL: '', D4U_API_URL: '', D4U_TOKEN: 'test-local-only',
  }
  const run = (...args) => exec(process.execPath, [binary, ...args], { cwd: home, env })
  const json = async (...args) => {
    const { stdout, stderr } = await run(...args, '--json')
    assert.equal(stderr, '')
    return JSON.parse(stdout)
  }
  return { home, temp, env, run, json }
}

async function distribution(t) {
  const calls = []
  const state = { bytes: Buffer.from('verified package') }
  const server = http.createServer((req, res) => {
    assert.equal(req.headers.authorization, undefined)
    assert.equal(req.headers['x-d4u-cli-version'], '0.17.0')
    assert.equal(req.headers['user-agent'], 'd4u-cli/0.17.0')
    calls.push(req.url)
    if (req.url === '/redirect') res.writeHead(302, { location: '/cli/manifest.json' }).end()
    else if (req.url.endsWith('manifest.json')) res.end(JSON.stringify(state.manifest))
    else if (req.url.endsWith('.tgz')) res.end(state.bytes)
    else res.writeHead(404).end()
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(() => server.close())
  const base = 'http://127.0.0.1:' + server.address().port
  state.manifest = {
    version: '0.18.0', tarball_url: base + '/release.tgz', sha256: sha256(state.bytes), min_node: 22,
  }
  return { base, calls, state }
}

test('version aliases print the package version without network access', async t => {
  const { run, json } = workspace(t)
  for (const flag of ['--version', '-v', 'version']) {
    assert.equal((await run(flag)).stdout.trim(), '0.17.0')
    assert.deepEqual(await json(flag), { version: '0.17.0' })
  }
})

test('skill sync only replaces shipped d4u-* directories in the selected targets', async t => {
  const { home, json, env } = workspace(t)
  const target = join(home, 'other skills')
  const source = join(home, 'package/skills')
  const bin = join(home, 'package/dist/bin.js')
  fs.mkdirSync(join(home, 'package/dist'), { recursive: true })
  fs.copyFileSync(binary, bin)
  for (const name of ['d4u-new', 'custom']) {
    fs.mkdirSync(join(source, name), { recursive: true })
    fs.writeFileSync(join(source, name, 'SKILL.md'), 'packaged')
  }
  for (const name of ['d4u-new', 'd4u-local', 'custom']) {
    fs.mkdirSync(join(target, name), { recursive: true })
    fs.writeFileSync(join(target, name, 'SKILL.md'), 'mine')
  }
  const { stdout } = await exec(process.execPath, [bin, 'skill', 'sync', '--target', target, '--json'], { env })
  assert.deepEqual(JSON.parse(stdout).skills, [{ name: 'd4u-new', path: join(target, 'd4u-new') }])
  assert.equal(fs.readFileSync(join(target, 'd4u-new/SKILL.md'), 'utf8'), 'packaged')
  for (const name of ['d4u-local', 'custom'])
    assert.equal(fs.readFileSync(join(target, name, 'SKILL.md'), 'utf8'), 'mine')
  assert.ok(!fs.existsSync(join(home, '.codex')))
  assert.equal((await json('skill', 'list')).skills.length, 14)
  assert.equal((await json('skill', 'sync')).skills.length, 14)
  assert.ok(!fs.existsSync(join(home, '.agents')))
  fs.mkdirSync(join(home, '.agents/skills'), { recursive: true })
  const { skills } = await json('skill', 'sync')
  assert.deepEqual(skills.map(s => s.path), ['.codex', '.agents'].flatMap(d =>
    ['d4u-banner','d4u-catalog','d4u-category','d4u-daily','d4u-feeds','d4u-landing','d4u-lp','d4u-lp-block','d4u-media','d4u-pay','d4u-pins','d4u-reviews','d4u-stories','d4u-tracking'].map(name => join(home, d, 'skills', name))))
  for (const { path } of skills) assert.ok(fs.existsSync(join(path, 'SKILL.md')))
})

test('upgrade --check respects API config, overrides and SemVer precedence without downloading', async t => {
  const { run, json, env } = workspace(t)
  const { base, calls, state } = await distribution(t)
  await json('config', 'set', '--url', base)
  assert.deepEqual(await json('upgrade', '--check', '--force'), {
    current_version: '0.17.0', latest_version: '0.18.0', min_version: null,
    update_available: true, force_upgrade: false, upgrade_message: null,
  })
  state.manifest.version = '0.17.0-rc.1'
  env.D4U_CLI_DIST_URL = base + '/custom/'
  assert.equal((await json('upgrade', '--check')).update_available, false)
  state.manifest.version = '0.17.0+build.5'
  assert.match((await run('upgrade', '--url', base + '/manifest.json')).stdout, /已是最新版.*--force.*同步/)
  assert.deepEqual(calls, ['/cli/manifest.json', '/custom/manifest.json', '/manifest.json'])
  state.manifest.version = '0.17.0-01'
  await assert.rejects(run('upgrade', '--check'), /SemVer/)
})

test('upgrade rejects unsafe manifest and tarball URLs and refuses redirects', async t => {
  const { run, env } = workspace(t)
  const { base, calls, state } = await distribution(t)
  env.D4U_API_URL = base
  await assert.rejects(run('upgrade', '--url', 'http://public.example/manifest.json'), /HTTPS/)
  await assert.rejects(run('upgrade', '--url', base + '/redirect'), /fetch failed/)
  state.manifest.tarball_url = 'http://public.example/release.tgz'
  await assert.rejects(run('upgrade'), /HTTPS/)
  state.manifest.tarball_url = base + '/redirect'
  await assert.rejects(run('upgrade'), /fetch failed/)
  assert.deepEqual(calls, ['/redirect', '/cli/manifest.json', '/cli/manifest.json', '/redirect'])
})

test('manifest minimum blocks business commands, including offline checks, but permits recovery commands', async t => {
  const { home, json, env, run } = workspace(t)
  const { base, state, calls } = await distribution(t)
  env.D4U_API_URL = base
  const validate = ['catalog', 'validate', join(__dirname, '../examples'), '--offline']
  Object.assign(state.manifest, { min_version: '0.3.0', upgrade_message: 'media update' })
  assert.deepEqual(await json('upgrade', '--check'), {
    current_version: '0.17.0', latest_version: '0.18.0', min_version: '0.3.0',
    update_available: true, force_upgrade: false, upgrade_message: 'media update',
  })
  assert.equal((await json(...validate)).valid, true)
  state.manifest.min_version = '0.17.1'
  assert.equal((await json('upgrade', '--check')).force_upgrade, true)
  for (const args of [validate, ['pins','list'], ['stories','list'], ['reviews','validate','.','--offline'], ['daily','publish','a','--yes'], ['whoami'], ['catalog','push','.'], ['catalog','publish','ring','--yes']])
    await assert.rejects(run(...args, '--json'), error => {
      assert.equal(error.code, 42)
      const result = JSON.parse(error.stdout)
      assert.match(result.message, /强制升级.*media update.*d4u upgrade/)
      assert.deepEqual(result, {
        code: 'CLI_UPGRADE_REQUIRED', current_version: '0.17.0', min_version: '0.17.1',
        latest_version: '0.18.0', upgrade_command: 'd4u upgrade', message: result.message,
      })
      return true
    })
  await assert.rejects(run('whoami'), error => error.code === 42 && /强制升级.*v0.17.1/.test(error.stderr))
  assert.equal((await json('version')).version, '0.17.0')
  assert.equal((await json('config', 'show')).url, base)
  assert.ok((await json('skill', 'sync')).skills.length)
  assert.deepEqual(calls, ['/cli/manifest.json', '/cli/manifest.json'])
  if (process.platform !== 'win32') {
    mockInstall(home, env)
    assert.equal((await json('upgrade')).upgraded, true)
  }
  state.manifest.min_version = 'v0.17.1'
  await assert.rejects(run('upgrade', '--check'), /min_version/)
})

function mockInstall(home, env) {
  const bin = join(home, 'bin')
  fs.mkdirSync(bin)
  env.PATH = bin + delimiter + env.PATH
  env.TEST_BIN = binary
  fs.writeFileSync(join(bin, 'npm'), [
    '#!/bin/sh', 'set -eu', 'test "$1" = install && test "$2" = -g || exit 2',
    'cp "$3" "$HOME/installed.tgz"', 'echo "npm output"',
    'if [ -n "$FAIL_NPM" ]; then exit 1; fi',
  ].join('\n'), { mode: 0o755 })
  fs.writeFileSync(join(bin, 'd4u'), '#!/bin/sh\nexec node "$TEST_BIN" "$@"\n', { mode: 0o755 })
  env.FAIL_NPM = ''
}

test('upgrade verifies bytes before npm, syncs skills after success and cleans up on every exit', posix, async t => {
  const { home, temp, run, json, env } = workspace(t)
  const { base, state } = await distribution(t)
  env.D4U_CLI_DIST_URL = base
  mockInstall(home, env)
  const installed = join(home, 'installed.tgz')
  const skill = join(home, '.codex/skills/d4u-catalog/SKILL.md')
  state.bytes = Buffer.from('tampered')
  await assert.rejects(run('upgrade', '--json'), error => {
    assert.match(JSON.parse(error.stdout).error, /SHA-256 mismatch/)
    return true
  })
  assert.ok(!fs.existsSync(installed))
  assert.deepEqual(fs.readdirSync(temp), [])
  state.bytes = Buffer.from('verified package')
  env.FAIL_NPM = 'yes'
  await assert.rejects(run('upgrade'))
  assert.ok(!fs.existsSync(skill))
  assert.deepEqual(fs.readdirSync(temp), [])
  env.FAIL_NPM = ''
  const result = await json('upgrade')
  assert.equal(result.upgraded, true)
  assert.deepEqual(fs.readFileSync(installed), state.bytes)
  assert.deepEqual(result.skills.map(s => s.name), ['d4u-banner','d4u-catalog','d4u-category','d4u-daily','d4u-feeds','d4u-landing','d4u-lp','d4u-lp-block','d4u-media','d4u-pay','d4u-pins','d4u-reviews','d4u-stories','d4u-tracking'])
  assert.ok(fs.existsSync(skill))
  assert.deepEqual(fs.readdirSync(temp), [])
  state.manifest.version = '0.17.0'
  assert.match((await run('upgrade', '--force')).stdout, /0.17.0 → v0.17.0[\s\S]+d4u-catalog/)
})

test('interactive reminder is silent in machine modes and caches both success and failure for 12h', async t => {
  const { home, env } = workspace(t)
  const { base, calls, state } = await distribution(t)
  state.manifest.min_version = '0.3.0'
  env.D4U_API_URL = base
  const tty = join(home, 'tty.cjs')
  fs.writeFileSync(tty, 'process.stderr.isTTY = true')
  const run = (...args) => exec(process.execPath, ['--require', tty, binary, ...args], { env })
  const file = join(home, '.d4u/update-check.json')
  for (const args of [['config', 'show', '--json'], ['version'], ['--version'], ['-v'], ['upgrade', '--check']])
    assert.equal((await run(...args)).stderr, '')
  assert.deepEqual(calls, ['/cli/manifest.json'])
  assert.equal(JSON.parse(fs.readFileSync(file)).latest_version, '0.18.0')
  fs.rmSync(file)
  const check = async () => (await run('config', 'show')).stderr
  const concurrent = await Promise.all([check(), check(), check()])
  assert.equal(concurrent.join(''), '新版本 d4u v0.18.0 已发布，运行 d4u upgrade 即可一键更新\n')
  assert.equal(await check(), '')
  assert.equal(calls.length, 2)
  fs.writeFileSync(file, JSON.stringify({ checked_at: Date.now() - 12 * 3600000 }))
  state.manifest = null
  assert.equal(await check(), '')
  assert.equal(await check(), '')
  assert.equal(calls.length, 3)
})

test('build:dist emits a deployable manifest, tarball and standalone installers', async t => {
  const { home, temp, env } = workspace(t)
  const { base, state } = await distribution(t)
  const dir = join(home, 'output')
  await exec(process.execPath, [join(__dirname, '../scripts/build-dist.mjs'),
    '--base-url', base + '/cli/', '--out-dir', dir])
  const manifest = JSON.parse(fs.readFileSync(join(dir, 'manifest.json')))
  const bytes = fs.readFileSync(join(dir, manifest.tarball))
  assert.equal(manifest.version, '0.17.0')
  assert.equal(manifest.min_version, '0.13.0')
  assert.equal(manifest.upgrade_message, 'v0.17.0 支持 d4u banner 本地压缩图片和视频、直传 R2 并排期上架。')
  assert.equal(manifest.min_node, 22)
  assert.equal(manifest.tarball, 'releases/365d4u-cli-0.17.0.tgz')
  assert.equal(manifest.tarball_url, base + '/cli/' + manifest.tarball)
  assert.equal(manifest.sha256, sha256(bytes))
  assert.equal(new Date(manifest.published_at).toISOString(), manifest.published_at)
  const files = [manifest.tarball, 'install.sh', 'install.ps1', 'manifest.json']
  assert.ok(files.reduce((sum, name) => sum + fs.statSync(join(dir, name)).size, 0) < 220000)
  for (const name of ['install.sh', 'install.ps1']) {
    const script = fs.readFileSync(join(dir, name), 'utf8')
    assert.ok(script.includes(base + '/cli') && script.includes('sha256') && !script.includes('__DOWNLOAD__'))
  }
  // Exercise the exact stdin script used by PowerShell even on hosts without pwsh.
  const ps = fs.readFileSync(join(dir, 'install.ps1'), 'utf8')
  const code = ps.match(/\$download = @'\r?\n([\s\S]*?)\r?\n'@/)[1]
  const file = join(home, 'download.tgz')
  state.manifest = manifest
  state.bytes = bytes
  const download = exec(process.execPath, ['-', base + '/cli', file], { env })
  download.child.stdin.end(code)
  await download
  assert.deepEqual(fs.readFileSync(file), bytes)
  if (process.platform === 'win32') return
  const sh = join(dir, 'install.sh')
  await exec('sh', ['-n', sh])
  mockInstall(home, env)
  state.bytes = Buffer.from('tampered')
  await assert.rejects(exec('sh', [sh], { env }), /SHA-256 mismatch/)
  assert.ok(!fs.existsSync(join(home, 'installed.tgz')))
  assert.deepEqual(fs.readdirSync(temp), [])
  state.bytes = bytes
  await exec('tar', ['-xzf', join(dir, manifest.tarball), '-C', home])
  const pkg = JSON.parse(fs.readFileSync(join(home, 'package/package.json')))
  assert.equal(pkg.version, manifest.version)
  assert.match(fs.readFileSync(join(home, 'package/README.md'), 'utf8'), /d4u banner upload/)
  assert.equal(pkg.dependencies.sharp, '^0.34.5')
  assert.equal(pkg.optionalDependencies?.sharp, undefined)
  assert.deepEqual(fs.readdirSync(join(home, 'package/skills')).sort(), ['d4u-banner','d4u-catalog','d4u-category','d4u-daily','d4u-feeds','d4u-landing','d4u-lp','d4u-lp-block','d4u-media','d4u-pay','d4u-pins','d4u-reviews','d4u-stories','d4u-tracking'])
  env.TEST_BIN = join(home, 'package/dist/bin.js')
  const { stdout } = await exec('sh', [sh], { env })
  assert.match(stdout, /Verified d4u v0.17.0[\s\S]+d4u-catalog[\s\S]+d4u login/)
  assert.deepEqual(fs.readFileSync(join(home, 'installed.tgz')), bytes)
  assert.deepEqual(fs.readdirSync(temp), [])
})
