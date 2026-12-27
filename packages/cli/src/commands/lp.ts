import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join, relative, resolve } from 'node:path'
import { output } from '../runtime'

export const lpFlags: Record<string, string[]> = {
  'lp list': [],
  'lp scaffold': ['template'],
  'lp check': ['static-only'],
  'lp preview': ['dry-run', 'static-only'],
  'lp publish': ['confirm', 'static-only'],
  'lp rollback': ['to', 'confirm'],
}

export class LpCommandError extends Error {
  constructor(readonly code: string, message: string, readonly details: Record<string, unknown> = {}) {
    super(message)
  }
}

export interface LpGuardrailViolation {
  code:
    | 'MUST_USE_LP_BASE_LAYOUT'
    | 'RAW_THIRD_PARTY_PIXEL_FORBIDDEN'
    | 'HARDCODED_SECRET_FORBIDDEN'
    | 'BACKDROP_BLUR_FORBIDDEN'
    | 'FIXED_BOTTOM_BAR_FORBIDDEN'
    | 'INVALID_CTA_LINK'
    | 'VENDOR_WORD_IN_COPY'
  file: string
  line?: number
  message: string
}

const SLUG_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/
const RESERVED = new Set(['index', '404', '500', 'api', 'assets', 'fonts', 'images', '_astro'])
const TEMPLATES = new Set(['custom-jewelry', 'pinterest-lookbook'])
const REF_RE = /^[a-zA-Z0-9._/@~^][a-zA-Z0-9._/@~^-]{0,127}$/
const SITE = 'https://www.365d4u.com'
const PREVIEW_HOST = process.env.D4U_LP_PREVIEW_HOST?.trim() || 'd4u-lp.team-gpt.workers.dev'

function resolveLpDir(): string {
  const envDir = process.env.D4U_LP_DIR?.trim()
  if (envDir) {
    const dir = resolve(envDir)
    if (!existsSync(dir)) throw new LpCommandError('LP_DIR_NOT_FOUND', 'D4U_LP_DIR not found: ' + dir)
    return dir
  }
  let cur = process.cwd()
  for (let i = 0; i < 8; i++) {
    const nested = join(cur, 'apps', 'lp')
    if (existsSync(join(nested, 'astro.config.mjs')) || existsSync(join(nested, 'src', 'pages'))) return nested
    if (existsSync(join(cur, 'astro.config.mjs')) && existsSync(join(cur, 'src', 'pages'))) return cur
    const parent = dirname(cur)
    if (parent === cur) break
    cur = parent
  }
  throw new LpCommandError('LP_DIR_NOT_FOUND', 'Cannot locate apps/lp. Run from repo root or set D4U_LP_DIR.')
}

function validateSlug(raw?: string): string {
  if (!raw || !SLUG_RE.test(raw)) throw new LpCommandError('INVALID_SLUG', `Invalid slug "${raw ?? ''}". Must match ^[a-z0-9]+(?:-[a-z0-9]+)*$`)
  if (RESERVED.has(raw)) throw new LpCommandError('RESERVED_SLUG', `Reserved slug "${raw}"`)
  return raw
}

const previewBranch = (slug: string) => `lp-preview/${slug}`
const previewUrl = (slug: string) => {
  const alias = `lp-preview-${slug}`.slice(0, 48).replace(/-+$/, '')
  return PREVIEW_HOST.endsWith('.workers.dev')
    ? `https://${alias}-${PREVIEW_HOST}/lp/${slug}?preview=1`
    : `https://${alias}.${PREVIEW_HOST}/lp/${slug}?preview=1`
}
const extractProp = (src: string, prop: string) =>
  src.match(new RegExp(`<LpBaseLayout[\\s\\S]*?\\b${prop}=["']([^"']*)["']`))?.[1]?.trim() ?? ''

function walk(dir: string, exts: readonly string[]): string[] {
  if (!existsSync(dir)) return []
  const out: string[] = []
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, e.name)
    if (e.isDirectory()) out.push(...walk(p, exts))
    else if (exts.some((ext) => e.name.endsWith(ext))) out.push(p)
  }
  return out.sort()
}

function listPages(lpDir: string) {
  const pagesDir = join(lpDir, 'src', 'pages')
  return walk(pagesDir, ['.astro'])
    .map((file) => {
      const slug = relative(pagesDir, file).replaceAll('\\', '/').replace(/\.astro$/, '')
      if (slug === 'index' || slug === '404' || slug.startsWith('_')) return null
      const src = readFileSync(file, 'utf8')
      return {
        slug,
        title: extractProp(src, 'title') || slug,
        description: extractProp(src, 'description'),
        og_image: extractProp(src, 'ogImage') || null,
        canonical_path: `/lp/${slug}`,
        canonical_url: `${SITE}/lp/${slug}`,
        file: relative(lpDir, file).replaceAll('\\', '/'),
        uses_base_layout: /import\s+LpBaseLayout\s+from\s+['"][^'"]*LpBaseLayout\.astro['"]/.test(src) && /<LpBaseLayout\b/.test(src) && /<\/LpBaseLayout>/.test(src),
      }
    })
    .filter((x): x is NonNullable<typeof x> => x !== null)
    .sort((a, b) => a.slug.localeCompare(b.slug))
}

function scaffoldPage(slug: string, tpl: 'custom-jewelry' | 'pinterest-lookbook'): string {
  const title = slug.split('-').map((s) => (s ? s[0]!.toUpperCase() + s.slice(1) : '')).join(' ')
  const cta = slug.replaceAll('-', '_')
  const isPin = tpl === 'pinterest-lookbook'
  const og = isPin ? '/lp/images/ring-hero.svg' : '/lp/images/pendant-hero.svg'
  const eyebrow = isPin ? '365D4U Visual Lookbook' : '365D4U High Custom Studio'
  const cards = isPin
    ? [
        { img: '/lp/images/ring-signet.svg', name: `${title} — Study 01`, spec: '14K Solid Gold', price: 'From $1,290' },
        { img: '/lp/images/ring-eternity.svg', name: `${title} — Study 02`, spec: '18K White Gold', price: 'From $1,850' },
        { img: '/lp/images/ring-legacy.svg', name: `${title} — Study 03`, spec: '14K Two-Tone Gold', price: 'From $2,150' },
      ]
    : [
        { img: '/lp/images/pendant-crest.svg', name: `${title} — Edition 01`, spec: '14K Solid Gold', price: 'From $1,680' },
        { img: '/lp/images/pendant-monogram.svg', name: `${title} — Edition 02`, spec: '18K Solid Gold', price: 'From $2,450' },
        { img: '/lp/images/pendant-portrait.svg', name: `${title} — Edition 03`, spec: '925 Silver / 14K', price: 'From $890' },
      ]
  return `---
import LpBaseLayout from '../kit/LpBaseLayout.astro'

const items = ${JSON.stringify(cards)} as const
---

<LpBaseLayout slug="${slug}" title="${title}" description="Bespoke ${title} crafted to order in solid gold and VVS stones by 365D4U." ogImage="${og}">
  <section class="w-full bg-[#FFFFFF] border-b border-[#E5E5E5] py-14 sm:py-20">
    <div class="mx-auto max-w-[1200px] px-4 sm:px-6 lg:px-8 space-y-6">
      <p class="m-0 text-[12px] font-semibold uppercase tracking-[0.16em] text-[#737373]">${eyebrow}</p>
      <h1 class="m-0 text-[36px] sm:text-[48px] font-semibold leading-[1.08] text-[#0B0B0B]">${title}</h1>
      <p class="m-0 text-[15px] sm:text-[17px] leading-relaxed text-[#595959] max-w-2xl">
        Crafted to order in hallmarked 14K/18K solid gold with 48-hour 3D CAD approval and insured worldwide delivery.
      </p>
      <div class="pt-2 flex flex-col sm:flex-row items-stretch sm:items-center gap-3">
        <a href="/product-category/high-custom" data-d4u-cta="${cta}_hero_primary" data-d4u-event="lead" data-d4u-placement="pdp_custom_cta" class="w-full sm:w-auto inline-flex items-center justify-center rounded-full bg-[#0B0B0B] px-7 py-3.5 text-[14px] font-medium text-white no-underline">Start Custom Commission</a>
        <a href="/contact" data-d4u-cta="${cta}_hero_contact" data-d4u-event="contact" data-d4u-placement="contact_page" data-d4u-channel="email" class="w-full sm:w-auto inline-flex items-center justify-center rounded-full border border-[#0B0B0B] bg-[#FFFFFF] px-7 py-3.5 text-[14px] font-medium text-[#0B0B0B] no-underline">Consult Our Atelier</a>
      </div>
    </div>
  </section>
  <section class="w-full bg-[#F6F6F6] py-16">
    <div class="mx-auto max-w-[1200px] px-4 sm:px-6 lg:px-8 grid grid-cols-1 md:grid-cols-3 gap-6">
      {items.map((item, i) => (
        <article class="rounded-xl border border-[#E5E5E5] bg-[#FFFFFF] overflow-hidden">
          <img src={item.img} alt={item.name} width={600} height={640} loading="lazy" class="w-full aspect-square object-cover block bg-[#F6F6F6]" />
          <div class="p-5 space-y-2">
            <p class="m-0 text-[11px] uppercase tracking-[0.12em] text-[#737373]">{item.spec}</p>
            <h2 class="m-0 text-[18px] font-semibold text-[#0B0B0B]">{item.name}</h2>
            <div class="pt-3 border-t border-[#E5E5E5] flex items-center justify-between">
              <span class="text-[14px] font-semibold text-[#0B0B0B] tabular-nums">{item.price}</span>
              <a href="/product-category/high-custom" data-d4u-cta={\`${cta}_card_\${i + 1}\`} data-d4u-event="lead" data-d4u-placement="pdp_custom_cta" class="rounded-full bg-[#0B0B0B] px-4 py-2 text-[12px] font-medium text-white no-underline">Customize</a>
            </div>
          </div>
        </article>
      ))}
    </div>
  </section>
</LpBaseLayout>
`
}

const lineOf = (s: string, idx: number) => s.slice(0, idx).split('\n').length

function scanGuardrails(lpDir: string, slug?: string): LpGuardrailViolation[] {
  const v: LpGuardrailViolation[] = []
  const pagesDir = join(lpDir, 'src', 'pages')
  const pageFiles = slug ? [join(pagesDir, `${slug}.astro`)] : walk(pagesDir, ['.astro'])
  for (const f of pageFiles) {
    if (!existsSync(f)) throw new LpCommandError('LP_PAGE_NOT_FOUND', 'Page not found: ' + relative(lpDir, f))
  }
  const pixels: [string, RegExp][] = [
    ['Meta Pixel', /connect\.facebook\.net|\bfbq\s*\(/i],
    ['Google Tag', /googletagmanager\.com|google-analytics\.com|\bgtag\s*\(/i],
    ['Pinterest Tag', /s\.pinimg\.com|\bpintrk\s*\(/i],
    ['TikTok Pixel', /analytics\.tiktok\.com|\bttq\s*\./i],
    ['Clarity', /clarity\.ms\/tag/i],
  ]
  const secrets = /\b(?:sk|rk|pk)_(?:live|test)_[A-Za-z0-9]{10,}\b|\b(?:ghp|gho|ghu|ghs)_[A-Za-z0-9]{20,}\b|github_pat_[A-Za-z0-9_]{20,}|\bAKIA[0-9A-Z]{16}\b|-----BEGIN [A-Z ]*PRIVATE KEY-----|\b(?:api[_-]?key|secret[_-]?key|access[_-]?token|private[_-]?key)\s*[:=]\s*['"][^'"]{10,}['"]/i
  const vendor = /\b(?:Cloudflare|Astro|Medusa|Tailwind(?:\s*CSS)?|Next\.js|Vercel|Wrangler|Amazon Web Services|AWS|R2 Bucket)\b/i

  for (const file of pageFiles) {
    const rel = relative(lpDir, file).replaceAll('\\', '/')
    const src = readFileSync(file, 'utf8')
    if (!(/import\s+LpBaseLayout\s+from\s+['"][^'"]*LpBaseLayout\.astro['"]/.test(src) && /<LpBaseLayout\b/.test(src) && /<\/LpBaseLayout>/.test(src))) {
      v.push({ code: 'MUST_USE_LP_BASE_LAYOUT', file: rel, line: 1, message: 'Must import and wrap page with LpBaseLayout.astro.' })
    }
    const text = src.replace(/^---[\s\S]*?---/, '').replace(/<(?:script|style)[\s\S]*?<\/(?:script|style)>/gi, '').replace(/<!--[\s\S]*?-->/g, '').replace(/<[^>]+>/g, ' ')
    const vm = text.match(vendor)
    if (vm) v.push({ code: 'VENDOR_WORD_IN_COPY', file: rel, message: `Forbidden tech/vendor term "${vm[0]}" in page copy.` })
  }

  const allFiles = [...pageFiles, ...walk(join(lpDir, 'src', 'components'), ['.astro', '.tsx', '.ts', '.jsx', '.js']), ...walk(join(lpDir, 'src', 'styles'), ['.css'])]
  for (const file of allFiles) {
    const rel = relative(lpDir, file).replaceAll('\\', '/')
    const src = readFileSync(file, 'utf8')
    for (const [label, re] of pixels) {
      const m = src.match(re)
      if (m && m.index !== undefined) v.push({ code: 'RAW_THIRD_PARTY_PIXEL_FORBIDDEN', file: rel, line: lineOf(src, m.index), message: `Raw ${label} forbidden; use src/kit/tracking.ts.` })
    }
    const sm = src.match(secrets)
    if (sm && sm.index !== undefined) v.push({ code: 'HARDCODED_SECRET_FORBIDDEN', file: rel, line: lineOf(src, sm.index), message: 'Potential hardcoded secret detected.' })
    const bm = src.match(/\bbackdrop-blur(?:-[a-z0-9[\]]+)?\b|backdrop-filter\s*:\s*blur/i)
    if (bm && bm.index !== undefined) v.push({ code: 'BACKDROP_BLUR_FORBIDDEN', file: rel, line: lineOf(src, bm.index), message: 'backdrop-blur is forbidden by brand guidelines.' })
    const fm = src.match(/class(?:Name)?\s*=\s*["'`][^"'`]*(?:\bfixed\b[^"'`]*\bbottom-0\b|\bbottom-0\b[^"'`]*\bfixed\b)[^"'`]*["'`]/i)
    if (fm && fm.index !== undefined) v.push({ code: 'FIXED_BOTTOM_BAR_FORBIDDEN', file: rel, line: lineOf(src, fm.index), message: 'fixed bottom-0 bars are forbidden.' })
    for (const am of src.matchAll(/<a\b[^>]*>/gi)) {
      const href = am[0].match(/\bhref\s*=\s*["']([^"']*)["']/i)?.[1]?.trim()
      if (href === undefined) continue
      const isCta = /\bdata-d4u-cta\b/i.test(am[0])
      if (!href || /^(?:javascript|data|http):/i.test(href) || /example\.(?:com|org|net)/i.test(href) || (isCta && href === '#')) {
        v.push({ code: 'INVALID_CTA_LINK', file: rel, line: lineOf(src, am.index ?? 0), message: `Invalid link href "${href}".` })
      }
    }
  }
  return v
}

function runNpm(lpDir: string, script: 'check' | 'build') {
  const res = spawnSync(process.platform === 'win32' ? 'npm.cmd' : 'npm', ['run', script], { cwd: lpDir, encoding: 'utf8', timeout: 180000 })
  return { ok: res.status === 0, exit_code: res.status ?? 1, summary: res.status === 0 ? `npm run ${script} passed` : (res.stderr || res.stdout || '').trim().slice(-1000) }
}

function runCheck(lpDir: string, slug: string | undefined, staticOnly: boolean) {
  const validSlug = slug ? validateSlug(slug) : undefined
  const violations = scanGuardrails(lpDir, validSlug)
  let astroCheck: { skipped?: boolean; ok: boolean; exit_code: number; summary?: string } = { skipped: true, ok: true, exit_code: 0 }
  let astroBuild: { skipped?: boolean; ok: boolean; exit_code: number; summary?: string } = { skipped: true, ok: true, exit_code: 0 }
  if (violations.length === 0 && !staticOnly) {
    astroCheck = runNpm(lpDir, 'check')
    astroBuild = astroCheck.ok ? runNpm(lpDir, 'build') : { skipped: true, ok: false, exit_code: 1, summary: 'Skipped after check failure' }
  }
  const ok = violations.length === 0 && astroCheck.ok && astroBuild.ok
  const result = { ok, scope: validSlug ? `/lp/${validSlug}` : 'all', static_guardrails: { ok: violations.length === 0, violation_count: violations.length, violations }, astro_check: astroCheck, astro_build: astroBuild }
  if (!ok) throw new LpCommandError('LP_CHECK_FAILED', violations.length ? `LP check failed (${violations.length} violation(s)).` : 'Astro check/build failed.', result)
  return result
}

function assertHumanActor(action: 'publish' | 'rollback', target: string) {
  if (process.env.D4U_ACTOR_MODE?.trim().toLowerCase() !== 'ai') return
  const isPub = action === 'publish'
  const cmd = isPub ? `d4u lp publish ${target} --confirm` : `d4u lp rollback --to ${target} --confirm`
  throw new LpCommandError('AI_PUBLISH_FORBIDDEN', `D4U_ACTOR_MODE=ai cannot run "d4u lp ${action}". Hand off preview for human confirmation.`, {
    code: 'AI_PUBLISH_FORBIDDEN',
    action,
    actor_mode: 'ai',
    ...(isPub ? { slug: target, preview_url: previewUrl(target) } : { target_ref: target }),
    human_command: cmd,
  })
}

export async function lpCommand(action: string, args: string[], opts: Record<string, string | boolean | undefined>) {
  const lpDir = resolveLpDir()

  if (action === 'list') {
    if (args.length) throw new LpCommandError('INVALID_ARGS', 'd4u lp list takes no arguments.')
    const pages = listPages(lpDir)
    return output({ lp_dir: lpDir, total: pages.length, pages }, () => {
      for (const p of pages) console.log(`${p.canonical_path}  [${p.slug}]  ${p.title}`)
    })
  }

  if (action === 'scaffold') {
    if (args.length !== 1) throw new LpCommandError('INVALID_ARGS', 'Usage: d4u lp scaffold <slug> [--template custom-jewelry|pinterest-lookbook]')
    const slug = validateSlug(args[0])
    const tpl = typeof opts.template === 'string' ? opts.template.trim() : 'custom-jewelry'
    if (!TEMPLATES.has(tpl)) throw new LpCommandError('INVALID_TEMPLATE', `Unsupported template "${tpl}".`)
    const file = join(lpDir, 'src', 'pages', `${slug}.astro`)
    mkdirSync(dirname(file), { recursive: true })
    if (existsSync(file)) throw new LpCommandError('SLUG_EXISTS', `Page already exists: ${relative(lpDir, file)}`)
    writeFileSync(file, scaffoldPage(slug, tpl as 'custom-jewelry' | 'pinterest-lookbook'), 'utf8')
    const data = { created: true, slug, template: tpl, file: relative(lpDir, file).replaceAll('\\', '/'), canonical_path: `/lp/${slug}`, canonical_url: `${SITE}/lp/${slug}` }
    return output(data, () => console.log(`Created ${data.file} (${data.canonical_path})`))
  }

  if (action === 'check') {
    if (args.length > 1) throw new LpCommandError('INVALID_ARGS', 'Usage: d4u lp check [slug] [--static-only]')
    const res = runCheck(lpDir, args[0], Boolean(opts['static-only']))
    return output(res, () => console.log(`LP check passed for ${res.scope}.`))
  }

  if (action === 'preview') {
    if (args.length !== 1) throw new LpCommandError('INVALID_ARGS', 'Usage: d4u lp preview <slug> [--dry-run] [--static-only]')
    const slug = validateSlug(args[0])
    const check = runCheck(lpDir, slug, Boolean(opts['static-only']))
    const branch = previewBranch(slug)
    const url = previewUrl(slug)
    const dryRun = Boolean(opts['dry-run'])
    let branchCreated = false
    if (!dryRun) {
      const st = spawnSync('git', ['status', '--porcelain'], { cwd: lpDir, encoding: 'utf8' })
      if (st.status === 0 && !st.stdout.trim()) branchCreated = spawnSync('git', ['checkout', '-B', branch], { cwd: lpDir, encoding: 'utf8' }).status === 0
    }
    const data = {
      ok: true, slug, dry_run: dryRun, branch, branch_created: branchCreated, preview_url: url,
      local_preview_url: `http://localhost:4321/lp/${slug}?preview=1`, zero_tracking_enforced: true, check,
      workflow_steps: [`git checkout -B ${branch}`, `git push -u origin ${branch}`],
      human_publish_command: `d4u lp publish ${slug} --confirm`,
    }
    return output(data, () => console.log(`Preview: ${url}\nBranch: ${branch}\nHuman publish: ${data.human_publish_command}`))
  }

  if (action === 'publish') {
    if (args.length !== 1) throw new LpCommandError('INVALID_ARGS', 'Usage: d4u lp publish <slug> --confirm')
    const slug = validateSlug(args[0])
    assertHumanActor('publish', slug)
    if (!opts.confirm) throw new LpCommandError('CONFIRM_REQUIRED', `Pass --confirm: d4u lp publish ${slug} --confirm`, { slug, preview_url: previewUrl(slug), human_command: `d4u lp publish ${slug} --confirm` })
    const check = runCheck(lpDir, slug, Boolean(opts['static-only']))
    const audit = {
      action: 'publish', status: 'confirmed_ready_for_controlled_release', slug,
      canonical_url: `${SITE}/lp/${slug}`, preview_branch: previewBranch(slug), preview_url: previewUrl(slug),
      actor: process.env.USER || process.env.USERNAME || 'human', actor_mode: process.env.D4U_ACTOR_MODE?.trim() || 'human',
      timestamp: new Date().toISOString(), force_push_forbidden: true, check,
      controlled_steps: [`Review ${previewUrl(slug)}`, `Merge PR from ${previewBranch(slug)} into main (never force-push main)`],
    }
    return output(audit, () => console.log(`Publish confirmed for ${audit.canonical_url} by ${audit.actor}.`))
  }

  if (action === 'rollback') {
    if (args.length) throw new LpCommandError('INVALID_ARGS', 'Usage: d4u lp rollback --to <ref> --confirm')
    const ref = typeof opts.to === 'string' ? opts.to.trim() : ''
    if (!ref || !REF_RE.test(ref)) throw new LpCommandError('INVALID_REF', 'Provide valid --to <ref>.')
    assertHumanActor('rollback', ref)
    if (!opts.confirm) throw new LpCommandError('CONFIRM_REQUIRED', `Pass --confirm: d4u lp rollback --to ${ref} --confirm`, { target_ref: ref, human_command: `d4u lp rollback --to ${ref} --confirm` })
    const audit = {
      action: 'rollback', status: 'confirmed_ready_for_controlled_rollback', target_ref: ref,
      actor: process.env.USER || process.env.USERNAME || 'human', actor_mode: process.env.D4U_ACTOR_MODE?.trim() || 'human',
      timestamp: new Date().toISOString(), force_push_forbidden: true,
      controlled_steps: [`git checkout -b lp-rollback/${ref.replace(/[^a-zA-Z0-9._-]/g, '-')}`, `git checkout ${ref} -- apps/lp`, 'd4u lp check', 'Open PR to main (never force-push main)'],
    }
    return output(audit, () => console.log(`Rollback confirmed to ${ref} by ${audit.actor}.`))
  }

  throw new LpCommandError('UNKNOWN_ACTION', `Unknown lp command "${action}". Run d4u --help`)
}
