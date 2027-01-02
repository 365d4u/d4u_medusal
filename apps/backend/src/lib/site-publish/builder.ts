import { spawn, type ChildProcessByStdio } from 'node:child_process'
import { lstat, mkdir, mkdtemp, readdir, readFile, realpath, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, isAbsolute, join, resolve } from 'node:path'
import type { Readable } from 'node:stream'
import { stripVTControlCharacters } from 'node:util'
import { siteGuardrailViolationSchema, type SiteGuardrailViolation } from '../../shared/contracts/site-publish'
import { workerCompatibility, workerModuleType } from './cloudflare-versions'
import { editableSource, GuardrailError, sha256, siteManifest, sitePolicy, type Files } from './guardrails'
import { SiteUnavailable } from './storage'

export class BuildFailure extends Error {}
const logLimit = 4096
export const templateDir = () => process.env.SITE_TEMPLATE_DIR || process.env.SITE_PUBLISH_TEMPLATE_DIR ||
  resolve(__dirname, '../../../../site')
export const templateEntries = ['src', 'public', 'scripts/site-guardrails.mjs', 'site-manifest.json',
  'astro.config.mjs', 'package.json', 'package-lock.json', 'tsconfig.json', 'wrangler.jsonc']

type SandboxCommand = 'guardrails' | 'astro' | 'wrangler'

// Uploaded Astro/TS executes at build time. Run with no network, inherited secrets or writable dependencies.
// No unsandboxed fallback. Only the trusted template guardrail script runs before the build.
function sandbox(root: string, deps: string, command: SandboxCommand) {
  const node = process.execPath
  const args = {
    guardrails: ['scripts/site-guardrails.mjs', '--json'],
    astro: ['node_modules/astro/astro.js', 'build'],
    wrangler: [join(deps, 'wrangler/bin/wrangler.js'), 'deploy', '--dry-run', '--outdir', 'bundle'],
  }[command]
  if (process.platform === 'linux') {
    const system = ['/usr', '/bin', '/lib', '/lib64'].flatMap(p => ['--ro-bind-try', p, p])
    return ['/usr/bin/bwrap', '--die-with-parent', '--unshare-all', '--new-session', ...system,
      '--ro-bind', '/etc/hosts', '/etc/hosts', '--dev', '/dev', '--proc', '/proc', '--tmpfs', '/tmp', '--ro-bind', node, node,
      '--ro-bind', deps, deps, '--bind', root, root, '--chdir', join(root, 'site'), node, ...args]
  }
  if (process.platform !== 'darwin') throw new BuildFailure('Unsupported build sandbox')
  const q = (p: string) => JSON.stringify(p)
  const policy = [
    '(version 1)', '(deny default)', '(allow process-fork sysctl-read mach-lookup)',
    '(allow process-exec (literal ' + q(node) + ') (subpath ' + q(deps) + '))',
    '(allow file-read-metadata)',
    // esbuild resolves Wrangler's virtual polyfills from the parent of node_modules.
    ...(command === 'wrangler' ? [
      '(allow file-read-data (literal ' + q(dirname(deps)) + ') (literal ' + q(join(deps, '../package.json')) +
        ') (literal ' + q(join(deps, '../tsconfig.json')) + '))',
    ] : []),
    '(allow file-read* (literal "/private/etc/hosts") (literal "/") (subpath "/System") (subpath "/usr/lib") (subpath "/usr/share") (subpath "/dev")' +
      ' (literal ' + q(node) + ') (subpath ' + q(deps) + ') (subpath ' + q(root) + '))',
    '(allow file-write* (subpath ' + q(root) + ') (literal "/dev/null"))',
  ].join('\n')
  return ['/usr/bin/sandbox-exec', '-p', policy, node, ...args]
}

async function execute(cwd: string, deps: string, command: SandboxCommand) {
  const root = dirname(cwd)
  const [cmd, ...argv] = sandbox(root, deps, command)
  const child = spawn(cmd, argv, {
    cwd, shell: false, detached: true,
    env: { HOME: root, TMPDIR: root, PATH: dirname(process.execPath), NODE_ENV: 'production', CI: '1',
      ASTRO_TELEMETRY_DISABLED: '1', WRANGLER_SEND_METRICS: 'false', WRANGLER_HIDE_BANNER: 'true' },
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  return captureSandbox(child, command, command === 'guardrails' ? 15000 : 120000)
}

function cleanLog(text: string) {
  return stripVTControlCharacters(text).replace(/\0/g, '')
    .replace(/\b(Bearer|Basic)\s+\S+/gi, '$1 [REDACTED]')
    .replace(/(\/\/)[^/\s@]+@/g, '$1[REDACTED]@')
    .replace(/(\b[\w-]{0,100}(?:token|secret|password|api[_-]?key|access[_-]?key|authorization|cookie|signature)[\w-]{0,60}["']?[ \t]*[:=])[^\r\n]*/gi, '$1[REDACTED]')
    .replace(/\b(?:d4u_cli_|sk_|pk_|eyJ)[\w.-]+/g, '[REDACTED]')
}

export async function captureSandbox(child: ChildProcessByStdio<null, Readable, Readable>,
  command: SandboxCommand, timeoutMs: number) {
  const report = command === 'guardrails'
  const started = performance.now()
  let timedOut = false, overflow = false
  const stop = () => {
    if (child.pid) { try { process.kill(-child.pid, 'SIGKILL') } catch { /* already exited */ } }
  }
  const timer = setTimeout(() => { timedOut = true; stop() }, timeoutMs)
  let stdout = '', stderr = ''
  child.stdout.setEncoding('utf8').on('data', (chunk: string) => {
    if (report) {
      if (stdout.length + chunk.length > 2_000_000) { overflow = true; stop() }
      else stdout += chunk
    } else stdout = (stdout + chunk).slice(-logLimit * 2)
  })
  child.stderr.setEncoding('utf8').on('data', (chunk: string) => { stderr = (stderr + chunk).slice(-logLimit * 2) })
  try {
    let startError = ''
    const { code, signal } = await new Promise<{ code: number | null, signal: NodeJS.Signals | null }>(ok => {
      child.once('error', (e: NodeJS.ErrnoException) => { startError = e.code ?? 'unknown' })
      child.once('exit', stop)
      child.once('close', (code, signal) => ok({ code, signal }))
    })
    const elapsedMs = Math.round(performance.now() - started)
    const out = cleanLog(stdout.slice(-logLimit * 2)), err = cleanLog(stderr)
    if (timedOut || overflow || startError || (code !== 0 && !(report && code === 1 && stdout))) {
      const header = command + ' timedOut=' + timedOut + ' elapsedMs=' + elapsedMs + ' exitCode=' + code + ' signal=' + signal +
        (startError ? ' startError=' + startError : '') + (overflow ? ' reportTooLarge=true' : '')
      const budget = Math.floor((logLimit - header.length - '\nstdout:\nstderr:'.length) / 2)
      throw new BuildFailure(header + '\nstdout:' + out.slice(-budget) + '\nstderr:' + err.slice(-budget))
    }
    return { code, stdout, tail: (out + err).slice(-logLimit) }
  } finally { clearTimeout(timer) }
}

async function collect(root: string, names: string[], files: Files = new Map(),
  budget = { entries: 5000, bytes: 64 * 1024 * 1024 }) {
  for (const name of names) {
    if (--budget.entries < 0) throw new BuildFailure('Too many build entries')
    const path = join(root, name)
    const stat = await lstat(path)
    if (stat.isDirectory()) await collect(root, (await readdir(path)).map(f => join(name, f)), files, budget)
    else if (stat.isFile() && stat.nlink === 1) {
      budget.bytes -= stat.size
      if (budget.bytes < 0) throw new BuildFailure('Build output exceeds limit')
      files.set(name, await readFile(path))
    } else throw new BuildFailure('Unsafe template or Astro output')
  }
  return files
}

async function stage(dir: string, files: Files) {
  for (const [path, body] of files) {
    const location = join(dir, path)
    await mkdir(dirname(location), { recursive: true })
    await writeFile(location, body, { flag: 'wx' })
  }
}

// With raw nodejs_compat, Astro detects a Node process and passes an async iterable
// to workerd's Response ("[object Object]"). Wrangler injects the Workers process
// shim before Astro loads, so it renders a web ReadableStream just like production.
async function bundleWorker(deps: string, modules: Files) {
  for (const name of modules.keys()) workerModuleType(name)
  // Keep build-created config, .env files and symlinks out of Wrangler's project.
  const root = await realpath(await mkdtemp(join(tmpdir(), 'site-bundle-')))
  const cwd = join(root, 'site')
  try {
    await stage(join(cwd, 'input'), modules)
    await writeFile(join(cwd, 'wrangler.json'), JSON.stringify({
      name: 'd4u-site', main: './input/index.js', ...workerCompatibility,
    }), { flag: 'wx' })
    await execute(cwd, deps, 'wrangler')
    const dir = join(cwd, 'bundle')
    if (!(await lstat(cwd)).isDirectory() || !(await lstat(dir)).isDirectory()) throw new BuildFailure('Invalid Wrangler output')
    const bundle = await collect(dir, await readdir(dir))
    bundle.delete('README.md')
    for (const name of bundle.keys()) {
      if (name.endsWith('.map')) bundle.delete(name)
      else workerModuleType(name)
    }
    if (!bundle.get('index.js')?.length) throw new BuildFailure('Missing bundled Worker')
    return bundle
  } finally {
    await rm(root, { recursive: true, force: true })
  }
}

export async function buildAstro(files: Files, template = templateDir(),
  violations: SiteGuardrailViolation[] = [], onBuild?: () => Promise<void>) {
  if (!isAbsolute(template)) throw new SiteUnavailable('Set SITE_TEMPLATE_DIR to the locked apps/site tree')
  const trusted = await collect(template, templateEntries)
  const manifest = siteManifest(trusted)
  const issues = [...violations]
  const material = new Map<string, Buffer>()
  for (const file of new Set([...trusted.keys(), ...files.keys()])) {
    const original = trusted.get(file), data = files.get(file)
    if (editableSource(file)) {
      if (data) material.set(file, data)
    } else {
      if ((!original || !data || sha256(original) !== sha256(data)) &&
          !issues.some(issue => issue.file === file && issue.rule_code === 'PROTECTED_PATH_MODIFIED')) issues.push({
        rule_code: 'PROTECTED_PATH_MODIFIED', file, message: 'Locked template differs from the snapshot',
      })
      if (original) material.set(file, original)
    }
  }
  const deps = await realpath(join(template, 'node_modules'))
  const root = await realpath(await mkdtemp(join(tmpdir(), 'site-preview-')))
  const cwd = join(root, 'site')
  try {
    await stage(cwd, material)
    const check = await execute(cwd, deps, 'guardrails')
    const report = JSON.parse(check.stdout)
    const local = siteGuardrailViolationSchema.array().parse(report.violations)
    if (report.guardrail_version !== manifest.guardrail_version || report.ok !== (check.code === 0) ||
        report.ok !== !local.length) throw new BuildFailure('Invalid site guardrail report')
    const merged = [...local, ...issues.filter(issue =>
      !local.some(v => v.rule_code === issue.rule_code && v.file === issue.file))]
    if (merged.length) throw new GuardrailError(merged)
    await onBuild?.()
    await mkdir(join(cwd, 'node_modules'))
    for (const name of await readdir(deps)) {
      if (!name.startsWith('.')) await symlink(join(deps, name), join(cwd, 'node_modules', name))
    }
    const { tail } = await execute(cwd, deps, 'astro')
    const dist = join(cwd, 'dist')
    if (!(await lstat(cwd)).isDirectory() || !(await lstat(dist)).isDirectory()) throw new BuildFailure('Invalid output')
    const output = await collect(dist, await readdir(dist))
    const assets: Files = new Map(), modules: Files = new Map()
    for (const [name, bytes] of output) {
      const route = '/' + name.split('/')[0].replace(/\.html?$/i, '').toLowerCase()
      if (sitePolicy.forbidden_routes.includes(route)) throw new GuardrailError([{
        file: name, rule_code: 'FORBIDDEN_SENSITIVE_ROUTE', message: 'Forbidden route in build output',
      }])
      if (name === '_worker.js') modules.set('index.js', bytes)
      else if (name.startsWith('_worker.js/')) modules.set(name.slice('_worker.js/'.length), bytes)
      else if (!['_routes.json', '.assetsignore', '_redirects', '_headers'].includes(name)) assets.set(name, bytes)
    }
    if (!modules.has('index.js') || !assets.size) throw new BuildFailure('Missing SSR Worker or static assets')
    return { assets, modules: await bundleWorker(deps, modules), tail }
  } finally {
    await rm(root, { recursive: true, force: true })
  }
}
