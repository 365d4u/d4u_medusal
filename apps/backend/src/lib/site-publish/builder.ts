import { spawn } from 'node:child_process'
import { cp, copyFile, mkdir, mkdtemp, readdir, readFile, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, isAbsolute, join, resolve } from 'node:path'
import { editableData, GuardrailError, sha256, type Files } from './guardrails'
import { SiteUnavailable } from './storage'

export class BuildFailure extends Error {}
const logLimit = 4096
async function runAstro(cwd: string) {
  const child = spawn(process.execPath, ['node_modules/astro/astro.js', 'build'], {
    cwd, shell: false, timeout: 120_000, killSignal: 'SIGKILL',
    env: { HOME: dirname(cwd), TMPDIR: dirname(cwd), PATH: dirname(process.execPath),
      NODE_ENV: 'production', ASTRO_TELEMETRY_DISABLED: '1', CI: '1' },
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  let tail = ''
  const capture = (chunk: Buffer) => { tail = (tail + chunk.toString()).slice(-logLimit) }
  child.stdout.on('data', capture)
  child.stderr.on('data', capture)
  await new Promise<void>((ok, fail) => {
    child.once('error', () => fail(new BuildFailure('Astro could not start')))
    child.once('close', code => code === 0 ? ok() : fail(new BuildFailure(tail || 'Astro build failed')))
  })
  await copyFile(join(cwd, 'dist/lp/404.html'), join(cwd, 'dist/404.html'))
  return tail
}

async function collect(root: string, dir = '', files: Files = new Map()) {
  for (const entry of await readdir(join(root, dir), { withFileTypes: true })) {
    const name = join(dir, entry.name)
    if (entry.isDirectory()) await collect(root, name, files)
    else if (entry.isFile()) files.set(name, await readFile(join(root, name)))
    else throw new BuildFailure('Unsafe Astro output')
  }
  return files
}

// The operator supplies a pinned, read-only apps/lp tree with npm ci dependencies and sibling
// packages/contracts/src. Never run a package script, config, or executable from the upload.
export async function buildAstro(files: Files, template = process.env.SITE_PUBLISH_TEMPLATE_DIR, run = runAstro) {
  if (!template || !isAbsolute(template)) throw new SiteUnavailable('Set SITE_PUBLISH_TEMPLATE_DIR to a locked apps/lp tree')
  const root = await mkdtemp(join(tmpdir(), 'site-preview-'))
  const cwd = join(root, 'apps/lp')
  try {
    await mkdir(cwd, { recursive: true })
    for (const name of ['astro.config.mjs', 'package.json', 'package-lock.json', 'tsconfig.json', 'wrangler.jsonc', 'src', 'public']) {
      await cp(join(template, name), join(cwd, name), { recursive: true, dereference: true })
    }
    // Fail closed on drift between the approved source archive and the provisioned template.
    const trusted = await collect(cwd)
    for (const [file, data] of files) {
      if (editableData(file)) continue
      const original = trusted.get(file)
      if (!original || sha256(original) !== sha256(data)) throw new GuardrailError([{
        rule_code: 'PROTECTED_PATH_MODIFIED', file, message: 'Locked template differs from the baseline',
      }])
    }
    await cp(resolve(template, '../../packages/contracts/src'), join(root, 'packages/contracts/src'), { recursive: true })
    // Keep framework caches local and dependencies read-only.
    await mkdir(join(cwd, 'node_modules'))
    for (const name of await readdir(join(template, 'node_modules'))) {
      if (!name.startsWith('.')) await symlink(join(template, 'node_modules', name), join(cwd, 'node_modules', name))
    }
    // A full snapshot replaces the editable subset, including removals from earlier releases.
    for (const path of trusted.keys()) if (editableData(path)) await rm(join(cwd, path))
    for (const [path, body] of files) {
      if (!editableData(path)) continue
      const location = join(cwd, path)
      await mkdir(dirname(location), { recursive: true })
      await writeFile(location, body, { flag: 'wx' })
    }
    const tail = (await run(cwd)).slice(-logLimit)
    const assets = await collect(join(cwd, 'dist'))
    if (!assets.has('lp/index.html')) throw new GuardrailError([{
      rule_code: 'ASTRO_BUILD_FAILED', file: 'dist', message: 'Missing landing page index',
    }])
    return { assets, tail }
  } finally {
    await rm(root, { recursive: true, force: true })
  }
}
