const assert = require('node:assert/strict')
const { test } = require('node:test')
const { execFile } = require('node:child_process')
const fs = require('node:fs')
const { tmpdir } = require('node:os')
const { join, resolve } = require('node:path')
const { promisify } = require('node:util')

const exec = promisify(execFile)
const binary = join(__dirname, '../dist/bin.js')
const realLpDir = resolve(__dirname, '../../../apps/lp')

function makeRunner(lpDir, extraEnv = {}) {
  return async (args, { expectCode = 0, json = true } = {}) => {
    const cliArgs = json ? [...args, '--json'] : args
    const env = { ...process.env, D4U_LP_DIR: lpDir, ...extraEnv }
    try {
      const { stdout, stderr } = await exec(process.execPath, [binary, ...cliArgs], { env })
      assert.equal(expectCode, 0, `Expected exit code ${expectCode} but got 0`)
      return json ? JSON.parse(stdout) : { stdout, stderr }
    } catch (err) {
      assert.equal(err.code, expectCode, `Expected exit code ${expectCode} but got ${err.code}: ${err.stderr || err.stdout}`)
      return json ? JSON.parse(err.stdout) : { stdout: err.stdout, stderr: err.stderr, code: err.code }
    }
  }
}

function tempLpWorkspace(t) {
  const dir = fs.mkdtempSync(join(tmpdir(), 'd4u-lp-test-'))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  fs.mkdirSync(join(dir, 'src', 'pages'), { recursive: true })
  fs.mkdirSync(join(dir, 'src', 'components'), { recursive: true })
  fs.mkdirSync(join(dir, 'src', 'styles'), { recursive: true })
  fs.writeFileSync(join(dir, 'astro.config.mjs'), 'export default { base: "/lp" }\n')
  return dir
}

test('d4u lp list discovers flagship JSON landing pages in apps/lp', async () => {
  const run = makeRunner(realLpDir)
  const res = await run(['lp', 'list'])
  assert.equal(res.total, 2)
  assert.deepEqual(
    res.pages.map((p) => p.slug),
    ['custom-pendant', 'pinterest-custom-rings'],
  )
  for (const page of res.pages) {
    assert.equal(page.canonical_path, `/lp/${page.slug}`)
    assert.equal(page.canonical_url, `https://www.365d4u.com/lp/${page.slug}`)
    assert.equal(page.uses_base_layout, true)
    assert.equal(page.source, 'json')
    assert.ok(page.block_count >= 4)
    assert.ok(page.title.length > 5)
  }
})

test('d4u lp blocks returns all 11 standard building blocks and 24 variants', async () => {
  const run = makeRunner(realLpDir)
  const res = await run(['lp', 'blocks'])
  assert.equal(res.schema_version, 1)
  assert.equal(res.total, 11)
  assert.equal(res.catalog_path, '/lp/_catalog/')
  assert.deepEqual(
    res.blocks.map((b) => b.type),
    [
      'hero',
      'trust-bar',
      'process-steps',
      'media-gallery',
      'material-compare',
      'reviews-grid',
      'estimator-cta',
      'faq-accordion',
      'closing-cta',
      'product-item',
      'waterfall-showcase',
    ],
  )
  const totalVariants = res.blocks.reduce((sum, b) => sum + b.variants.length, 0)
  assert.equal(totalVariants, 24)
})

test('d4u lp compose creates schema-valid JSON pages for all presets and check rejects bad JSON', async (t) => {
  const lpDir = tempLpWorkspace(t)
  const run = makeRunner(lpDir)

  const badPreset = await run(['lp', 'compose', 'valentine-drop', '--preset', 'invalid'], { expectCode: 1 })
  assert.equal(badPreset.code, 'INVALID_PRESET')

  const composed1 = await run(['lp', 'compose', 'valentine-drop', '--preset', 'custom-jewelry'])
  assert.equal(composed1.created, true)
  assert.equal(composed1.preset, 'custom-jewelry')
  assert.equal(composed1.file, 'src/content/pages/valentine-drop.json')
  assert.ok(composed1.block_count >= 5)

  const composed2 = await run(['lp', 'compose', 'pin-bracelets', '--preset', 'pinterest-lookbook'])
  assert.equal(composed2.created, true)
  assert.equal(composed2.header_mode, 'standard')

  const composed3 = await run(['lp', 'compose', 'vip-minimal', '--preset', 'blank'])
  assert.equal(composed3.created, true)
  assert.equal(composed3.block_count, 2)

  // Duplicate rejected
  const dup = await run(['lp', 'compose', 'valentine-drop'], { expectCode: 1 })
  assert.equal(dup.code, 'SLUG_EXISTS')

  // All 3 pass static + schema validation
  const okCheck = await run(['lp', 'check', '--static-only'])
  assert.equal(okCheck.ok, true)
  assert.equal(okCheck.static_guardrails.violation_count, 0)

  // Invalid block type / variant / URL / vendor copy blocked by check
  const badJsonPath = join(lpDir, 'src', 'content', 'pages', 'broken-campaign.json')
  fs.writeFileSync(
    badJsonPath,
    JSON.stringify({
      schemaVersion: 1,
      slug: 'broken-campaign',
      title: 'Powered by Cloudflare',
      description: 'Invalid test page',
      blocks: [
        {
          type: 'closing-cta',
          variant: 'unknown-variant',
          title: 'Bad',
          primaryCta: { label: 'Bad', href: 'javascript:alert(1)' },
        },
      ],
    }),
    'utf8',
  )
  const badCheck = await run(['lp', 'check', 'broken-campaign', '--static-only'], { expectCode: 1 })
  assert.equal(badCheck.code, 'LP_CHECK_FAILED')
  const codes = new Set(badCheck.static_guardrails.violations.map((v) => v.code))
  assert.ok(codes.has('INVALID_LP_PAGE_SCHEMA'))
  assert.ok(codes.has('VENDOR_WORD_IN_COPY'))
})

test('d4u lp block scaffold generates schema, Astro, and preview files with registration guide', async (t) => {
  const lpDir = tempLpWorkspace(t)
  const run = makeRunner(lpDir)

  const existing = await run(['lp', 'block', 'scaffold', 'hero'], { expectCode: 1 })
  assert.equal(existing.code, 'BLOCK_EXISTS')

  const invalid = await run(['lp', 'block', 'scaffold', 'Bad_Block'], { expectCode: 1 })
  assert.equal(invalid.code, 'INVALID_BLOCK_ID')

  const res = await run(['lp', 'block', 'scaffold', 'atelier-video-reel'])
  assert.equal(res.created, true)
  assert.equal(res.block_id, 'atelier-video-reel')
  assert.equal(res.component_name, 'AtelierVideoReelBlock')
  assert.deepEqual(res.files, [
    'src/blocks/atelier-video-reel/schema.ts',
    'src/blocks/atelier-video-reel/AtelierVideoReelBlock.astro',
    'src/blocks/atelier-video-reel/preview.ts',
  ])
  for (const rel of res.files) {
    assert.ok(fs.existsSync(join(lpDir, rel)))
  }
  assert.ok(res.registration_steps.length >= 4)

  const dup = await run(['lp', 'block', 'scaffold', 'atelier-video-reel'], { expectCode: 1 })
  assert.equal(dup.code, 'BLOCK_DIR_EXISTS')
})

test('d4u lp check --static-only passes cleanly on real apps/lp pages', async () => {
  const run = makeRunner(realLpDir)
  const res = await run(['lp', 'check', '--static-only'])
  assert.equal(res.ok, true)
  assert.equal(res.static_guardrails.violation_count, 0)
})

test('d4u lp scaffold validates slugs, generates both templates, and passes static checks', async (t) => {
  const lpDir = tempLpWorkspace(t)
  const run = makeRunner(lpDir)

  // Invalid & reserved slugs rejected
  for (const badSlug of ['UpperCase', 'bad_slug', '../escape', 'index', 'api', 'leading-', 'bad--slug']) {
    const err = await run(['lp', 'scaffold', badSlug], { expectCode: 1 })
    assert.ok(['INVALID_SLUG', 'RESERVED_SLUG'].includes(err.code))
  }

  // Unsupported template rejected
  const badTpl = await run(['lp', 'scaffold', 'summer-chains', '--template', 'unknown'], { expectCode: 1 })
  assert.equal(badTpl.code, 'INVALID_TEMPLATE')

  // Scaffold custom-jewelry (default)
  const first = await run(['lp', 'scaffold', 'summer-chains'])
  assert.equal(first.created, true)
  assert.equal(first.template, 'custom-jewelry')
  assert.equal(first.canonical_path, '/lp/summer-chains')

  // Duplicate slug rejected
  const dup = await run(['lp', 'scaffold', 'summer-chains'], { expectCode: 1 })
  assert.equal(dup.code, 'SLUG_EXISTS')

  // Scaffold pinterest-lookbook
  const second = await run(['lp', 'scaffold', 'holiday-signets', '--template', 'pinterest-lookbook'])
  assert.equal(second.created, true)
  assert.equal(second.template, 'pinterest-lookbook')

  // Both pass static check
  const check = await run(['lp', 'check', '--static-only'])
  assert.equal(check.ok, true)
  assert.equal(check.static_guardrails.violation_count, 0)

  // List returns both sorted
  const list = await run(['lp', 'list'])
  assert.deepEqual(list.pages.map((p) => p.slug), ['holiday-signets', 'summer-chains'])
})

test('d4u lp check blocks missing LpBaseLayout, raw pixels, secrets, backdrop-blur, fixed bottom-0, bad CTA, and vendor words', async (t) => {
  const lpDir = tempLpWorkspace(t)
  const run = makeRunner(lpDir)
  const badPage = join(lpDir, 'src', 'pages', 'bad-campaign.astro')

  fs.writeFileSync(
    badPage,
    `---
const secret = "sk_live_1234567890abcdef"
---
<html>
  <body>
    <script src="https://connect.facebook.net/en_US/fbevents.js"></script>
    <div class="backdrop-blur-md">Powered by Cloudflare and Astro</div>
    <a href="javascript:alert(1)" data-d4u-cta="bad_cta">Click</a>
    <div class="fixed bottom-0 inset-x-0">Floating bar</div>
  </body>
</html>
`,
    'utf8',
  )

  const err = await run(['lp', 'check', 'bad-campaign', '--static-only'], { expectCode: 1 })
  assert.equal(err.code, 'LP_CHECK_FAILED')
  const codes = new Set(err.static_guardrails.violations.map((v) => v.code))
  assert.ok(codes.has('MUST_USE_LP_BASE_LAYOUT'))
  assert.ok(codes.has('RAW_THIRD_PARTY_PIXEL_FORBIDDEN'))
  assert.ok(codes.has('HARDCODED_SECRET_FORBIDDEN'))
  assert.ok(codes.has('BACKDROP_BLUR_FORBIDDEN'))
  assert.ok(codes.has('FIXED_BOTTOM_BAR_FORBIDDEN'))
  assert.ok(codes.has('INVALID_CTA_LINK'))
  assert.ok(codes.has('VENDOR_WORD_IN_COPY'))
})

test('d4u lp check validates product-item, waterfall-showcase, and video URL allowlist', async (t) => {
  const lpDir = tempLpWorkspace(t)
  const run = makeRunner(lpDir)
  fs.mkdirSync(join(lpDir, 'src', 'content', 'pages'), { recursive: true })

  // Valid JSON page using both new blocks + trusted video URL + ?contact=1
  fs.writeFileSync(
    join(lpDir, 'src', 'content', 'pages', 'jewelry-collection.json'),
    JSON.stringify({
      schemaVersion: 1,
      slug: 'jewelry-collection',
      title: 'Signature Jewelry Collection',
      description: 'Fine jewelry pieces and workshop showcase by 365D4U.',
      blocks: [
        {
          type: 'product-item',
          variant: 'product-grid',
          surface: 'white',
          title: 'Best Sellers',
          columns: 4,
          items: [
            {
              id: 'item_1',
              title: '12mm Emerald-Cut Infinity Chain',
              image: { src: 'https://img.3654u.top/c365/2026/03/CT25NOV2065%E5%9B%BE%E7%89%87-5.jpg', alt: 'Infinity Chain' },
              videoUrl: 'https://img.3654u.top/c365/2026/03/CT25NOV2065%E8%A7%86%E9%A2%91-.mp4',
              videoDuration: '0:12',
              preferVideo: true,
              priceUsd: 399,
              showKlarnaHint: true,
              primaryCta: { label: 'View Piece', href: '/product/12mm-emerald-cut-infinity-chain' },
              secondaryCta: { label: 'Ask a Jeweler', href: '?contact=1' },
            },
            {
              id: 'item_2',
              title: '3-Inch Openwork Initial Pendant',
              image: { src: 'https://img.3654u.top/c365/medusa/1-01MB0E43DDN1FMGMG29HG6Z3N7.webp', alt: 'Initial Pendant' },
              videoUrl: 'https://img.3654u.top/c365/medusa/video-2f9aa001-20e3-4c72-911c-76a647442041-01MB5AK58VE30JQ7Q6YK1J8XHB.mp4',
              priceUsd: 499,
              primaryCta: { label: 'View Piece', href: '/product/3-inch-s-3d-openwork-initial-pendant-rts' },
            },
          ],
        },
        {
          type: 'waterfall-showcase',
          variant: 'editorial-mosaic',
          surface: 'obsidian',
          title: 'Atelier Visual Archive',
          items: [
            {
              id: 'wf_1',
              mediaType: 'video',
              aspectRatio: 'portrait',
              title: 'Atelier Reel',
              image: { src: 'https://img.3654u.top/c365/2025/10/04-9-1.jpg', alt: 'Reel Poster' },
              videoUrl: 'https://img.3654u.top/c365/2026/04/output.mp4',
              cta: { label: 'Ask a Jeweler', href: '?contact=1' },
            },
          ],
        },
      ],
    }),
    'utf8',
  )

  const okRes = await run(['lp', 'check', 'jewelry-collection', '--static-only'])
  assert.equal(okRes.ok, true)
  assert.equal(okRes.static_guardrails.violation_count, 0)

  // Invalid video URL in JSON page fails schema validation
  fs.writeFileSync(
    join(lpDir, 'src', 'content', 'pages', 'bad-video-json.json'),
    JSON.stringify({
      schemaVersion: 1,
      slug: 'bad-video-json',
      title: 'Bad Video',
      description: 'Should fail video URL whitelist.',
      blocks: [
        {
          type: 'waterfall-showcase',
          title: 'Bad Video Showcase',
          items: [
            {
              id: 'wf_bad',
              mediaType: 'video',
              title: 'Untrusted Clip',
              image: { src: 'https://img.3654u.top/c365/2025/10/01-10-1.jpg', alt: 'Poster' },
              videoUrl: 'https://untrusted.cdn.test/clip.mp4',
            },
          ],
        },
      ],
    }),
    'utf8',
  )
  const badJsonRes = await run(['lp', 'check', 'bad-video-json', '--static-only'], { expectCode: 1 })
  assert.equal(badJsonRes.code, 'LP_CHECK_FAILED')
  assert.ok(badJsonRes.static_guardrails.violations.some((v) => v.code === 'INVALID_LP_PAGE_SCHEMA'))

  // Invalid video URL in static .astro page fails static guardrail
  fs.writeFileSync(
    join(lpDir, 'src', 'pages', 'bad-video-astro.astro'),
    `---
import LpBaseLayout from '../kit/LpBaseLayout.astro'
---
<LpBaseLayout slug="bad-video-astro" title="Bad Video" description="Bad">
  <video src="https://evil.cdn.test/clip.mp4" controls></video>
</LpBaseLayout>
`,
    'utf8',
  )
  const badAstroRes = await run(['lp', 'check', 'bad-video-astro', '--static-only'], { expectCode: 1 })
  assert.equal(badAstroRes.code, 'LP_CHECK_FAILED')
  assert.ok(badAstroRes.static_guardrails.violations.some((v) => v.code === 'INVALID_VIDEO_URL'))
})

test('d4u lp preview --dry-run outputs zero-tracking preview URL and draft branch', async (t) => {
  const lpDir = tempLpWorkspace(t)
  const run = makeRunner(lpDir)
  await run(['lp', 'scaffold', 'ig-gold-cuban'])

  const preview = await run(['lp', 'preview', 'ig-gold-cuban', '--dry-run', '--static-only'])
  assert.equal(preview.ok, true)
  assert.equal(preview.dry_run, true)
  assert.equal(preview.branch, 'lp-preview/ig-gold-cuban')
  assert.equal(preview.preview_url, 'https://lp-preview-ig-gold-cuban-d4u-lp.team-gpt.workers.dev/lp/ig-gold-cuban?preview=1')
  assert.equal(preview.zero_tracking_enforced, true)
})

test('d4u lp publish and rollback enforce AI_PUBLISH_FORBIDDEN and human --confirm', async (t) => {
  const lpDir = tempLpWorkspace(t)
  const setupRun = makeRunner(lpDir)
  await setupRun(['lp', 'scaffold', 'ig-pendant-drop'])

  // AI actor is strictly blocked on publish (JSON + human output)
  const aiRun = makeRunner(lpDir, { D4U_ACTOR_MODE: 'ai' })
  const aiPub = await aiRun(['lp', 'publish', 'ig-pendant-drop', '--confirm', '--static-only'], { expectCode: 1 })
  assert.equal(aiPub.code, 'AI_PUBLISH_FORBIDDEN')
  assert.equal(aiPub.preview_url, 'https://lp-preview-ig-pendant-drop-d4u-lp.team-gpt.workers.dev/lp/ig-pendant-drop?preview=1')
  assert.equal(aiPub.human_command, 'd4u lp publish ig-pendant-drop --confirm')

  const aiPubHuman = await aiRun(['lp', 'publish', 'ig-pendant-drop', '--confirm', '--static-only'], { expectCode: 1, json: false })
  assert.match(aiPubHuman.stderr, /AI_PUBLISH_FORBIDDEN/)
  assert.match(aiPubHuman.stderr, /d4u lp publish ig-pendant-drop --confirm/)

  // AI actor is strictly blocked on rollback
  const aiRb = await aiRun(['lp', 'rollback', '--to', '55358fee', '--confirm'], { expectCode: 1 })
  assert.equal(aiRb.code, 'AI_PUBLISH_FORBIDDEN')
  assert.equal(aiRb.human_command, 'd4u lp rollback --to 55358fee --confirm')

  // Human without --confirm is blocked with CONFIRM_REQUIRED
  const humanRun = makeRunner(lpDir, { D4U_ACTOR_MODE: 'human' })
  const noConfirm = await humanRun(['lp', 'publish', 'ig-pendant-drop', '--static-only'], { expectCode: 1 })
  assert.equal(noConfirm.code, 'CONFIRM_REQUIRED')

  // Human with --confirm gets structured audit record with no force-push
  const pubOk = await humanRun(['lp', 'publish', 'ig-pendant-drop', '--confirm', '--static-only'])
  assert.equal(pubOk.action, 'publish')
  assert.equal(pubOk.force_push_forbidden, true)
  assert.equal(pubOk.canonical_url, 'https://www.365d4u.com/lp/ig-pendant-drop')

  const rbOk = await humanRun(['lp', 'rollback', '--to', '55358fee', '--confirm'])
  assert.equal(rbOk.action, 'rollback')
  assert.equal(rbOk.target_ref, '55358fee')
  assert.equal(rbOk.force_push_forbidden, true)
})
