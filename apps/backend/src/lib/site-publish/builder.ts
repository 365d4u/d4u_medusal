import { spawn } from 'node:child_process'
import { lstat, mkdir, mkdtemp, readdir, readFile, realpath, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, isAbsolute, join, resolve } from 'node:path'
import { siteGuardrailViolationSchema, type SiteGuardrailViolation } from '../../shared/contracts/site-publish'
import { editableSource, GuardrailError, sha256, siteManifest, sitePolicy, type Files } from './guardrails'
import { SiteUnavailable } from './storage'

export class BuildFailure extends Error {}
const logLimit = 4096
export const templateDir = () => process.env.SITE_TEMPLATE_DIR || process.env.SITE_PUBLISH_TEMPLATE_DIR ||
  resolve(__dirname, '../../../../site')
export const templateEntries = ['src', 'public', 'scripts/site-guardrails.mjs', 'site-manifest.json',
  'astro.config.mjs', 'package.json', 'package-lock.json', 'tsconfig.json', 'wrangler.jsonc']

// Uploaded Astro/TS executes at build time. Run with no network, inherited secrets or writable dependencies.
// No unsandboxed fallback. Only the trusted template guardrail script runs before the build.
function sandbox(root: string, deps: string, args: string[]) {
  const node = process.execPath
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
    '(allow file-read* (literal "/private/etc/hosts") (literal "/") (subpath "/System") (subpath "/usr/lib") (subpath "/usr/share") (subpath "/dev")' +
      ' (literal ' + q(node) + ') (subpath ' + q(deps) + ') (subpath ' + q(root) + '))',
    '(allow file-write* (subpath ' + q(root) + ') (literal "/dev/null"))',
  ].join('\n')
  return ['/usr/bin/sandbox-exec', '-p', policy, node, ...args]
}

async function execute(cwd: string, deps: string, args: string[], report = false) {
  const root = dirname(cwd)
  const [cmd, ...argv] = sandbox(root, deps, args)
  const child = spawn(cmd, argv, {
    cwd, shell: false, detached: true,
    env: { HOME: root, TMPDIR: root, PATH: dirname(process.execPath),
      NODE_ENV: 'production', ASTRO_TELEMETRY_DISABLED: '1', CI: '1' },
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  const stop = () => {
    if (child.pid) { try { process.kill(-child.pid, 'SIGKILL') } catch { /* already exited */ } }
  }
  const timer = setTimeout(stop, report ? 15000 : 120000)
  let tail = '', stdout = ''
  child.stdout.setEncoding('utf8').on('data', (chunk: string) => {
    if (report) {
      if (stdout.length > 2_000_000) stop()
      else stdout += chunk
    } else tail = (tail + chunk).slice(-logLimit)
  })
  child.stderr.setEncoding('utf8').on('data', (chunk: string) => { tail = (tail + chunk).slice(-logLimit) })
  try {
    const code = await new Promise<number | null>((ok, fail) => {
      child.once('error', () => fail(new BuildFailure('Build sandbox could not start')))
      child.once('exit', stop)
      child.once('close', ok)
    })
    if (code !== 0 && !(report && code === 1 && stdout)) throw new BuildFailure(tail || 'Sandboxed command failed')
    return { code, stdout, tail }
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
    for (const [path, body] of material) {
      const location = join(cwd, path)
      await mkdir(dirname(location), { recursive: true })
      await writeFile(location, body, { flag: 'wx' })
    }
    const check = await execute(cwd, deps, ['scripts/site-guardrails.mjs', '--json'], true)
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
    const { tail } = await execute(cwd, deps, ['node_modules/astro/astro.js', 'build'])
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
    return { assets, modules, tail }
  } finally {
    await rm(root, { recursive: true, force: true })
  }
}
