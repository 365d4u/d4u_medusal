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

test('d4u lp list discovers flagship landing pages in apps/lp', async () => {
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
    assert.ok(page.title.length > 5)
  }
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
