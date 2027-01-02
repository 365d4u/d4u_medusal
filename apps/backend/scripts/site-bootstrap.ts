import { randomUUID } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { templateDir, templateEntries } from '../src/lib/site-publish/builder'
import { Pool } from 'pg'
import { sha256, siteManifest, unpackArchive } from '../src/lib/site-publish/guardrails'
import { privateArchives, type Archives } from '../src/lib/site-publish/storage'
import { websiteTransaction } from '../src/worker/enqueue'

export function templateArchive(dir = templateDir()) {
  // Explicit source roots exclude caches, node_modules, dist and machine-specific environment files.
  return execFileSync('tar', ['--format=ustar', '-czf', '-', '-C', dir, ...templateEntries], {
    env: { PATH: process.env.PATH, COPYFILE_DISABLE: '1' }, maxBuffer: 20 * 1024 * 1024,
  })
}

// One-shot, operator-only registration of a known live source archive. Never deploy or migrate.
export async function bootstrapSite(pool: Pool, body: Buffer, version: string, actor: string,
  storage: Pick<Archives, 'snapshot'> = privateArchives()) {
  if (!/^[\w-]{1,128}$/.test(version) || !actor.trim()) throw new Error('Invalid baseline identity')
  const files = unpackArchive(body)
  const manifest = siteManifest(files)
  if (!files.has('scripts/site-guardrails.mjs') || !files.has('src/pages/index.astro') || ![...files.keys()].some(path => /^src\/content\/pages\/[\w-]+\.json$/.test(path)) ||
      [...files.keys()].some(path => /(^|\/)\.|(^|\/)node_modules\//.test(path) ||
        !/^(?:src\/|public\/|scripts\/site-guardrails\.mjs$|site-manifest\.json$|astro\.config\.mjs$|package(?:-lock)?\.json$|tsconfig\.json$|wrangler\.jsonc$)/.test(path)))
    throw new Error('Unexpected baseline files')
  return websiteTransaction(pool, async tx => {
    const { rows: [s] } = await tx.query(`SELECT current_release_id,current_version FROM d4u_site_state
      WHERE site_key='default' FOR UPDATE`)
    if (!s || s.current_release_id || Number(s.current_version) !== 0) throw new Error('Site unavailable or already initialized')
    const release = randomUUID()
    const key = 'site/snapshots/' + release + '.tar.gz'
    await storage.snapshot(key, body)
    await tx.query(`INSERT INTO d4u_site_release
      (site_key,release_id,version,snapshot_object_key,snapshot_sha256,snapshot_size_bytes,cf_version_id,
       summary,actor,actor_mode,is_current) VALUES ('default',$1,0,$2,$3,$4,$5,'Initial live baseline',$6,'human',true)`,
      [release, key, sha256(body), body.length, version, actor])
    await tx.query(`UPDATE d4u_site_state SET current_release_id=$1,guardrail_version=$2,
      editable_paths_json=$3,protected_paths_json=$4,updated_at=now() WHERE site_key='default'`,
      [release, manifest.guardrail_version, JSON.stringify(manifest.editable_paths), JSON.stringify(manifest.protected_paths)])
    return release
  })
}

async function main() {
  const [version, actor] = process.argv.slice(2)
  if (!version || !actor || !process.env.DATABASE_URL) throw new Error('Missing bootstrap arguments')
  const pool = new Pool({ connectionString: process.env.DATABASE_URL })
  try { console.log(await bootstrapSite(pool, templateArchive(), version, actor)) }
  finally { await pool.end() }
}
if (require.main === module) main().catch(() => {
  console.error('Site bootstrap failed. Check database state, private R2, archive, live CF version and operator ID.')
  process.exitCode = 1
})
