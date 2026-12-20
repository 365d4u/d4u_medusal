import { randomUUID } from 'node:crypto'
import type { ExecArgs } from '@medusajs/framework/types'
import { z } from '@medusajs/framework/zod'
import { iamConfig } from '../modules/staff-iam/config'
import { readDirectory } from '../modules/staff-iam/access'
import { grantInput, saveGrant } from '../modules/staff-iam/management'
import { audit, bumpRevision, invalidatePeople, lockDirectory, pool, scopeValues, transaction } from '../modules/staff-iam/store'

// Operator-supplied open IDs only. Never resolve an employee by display name or email.
const batch = z.array(grantInput.extend({openId:z.string().min(1)}).strict()).nonempty()
  .refine(rows => new Set(rows.map(r => r.openId)).size === rows.length &&
    rows.every(r => r.isSuperAdmin || r.permissions.length > 0))

export async function bootstrap(args: string[]) {
  const cleanup = args.includes('--cleanup-dry-run')
  const apply = args.includes('--apply')
  if (args.some(arg => !['--dry-run','--apply','--cleanup-dry-run'].includes(arg)) ||
      apply === args.includes('--dry-run') || (cleanup && (apply || process.env.BUSINESS_ENVIRONMENT !== 'test')))
    throw Error('Choose --dry-run or --apply. --cleanup-dry-run requires --dry-run and the test environment.')
  const config = iamConfig()
  return transaction(async db => {
    if (apply) await lockDirectory(db,config)
    else await db.query('SET TRANSACTION READ ONLY')
    if (cleanup) {
      // Count only. Never delete users or rewrite historical ownership, even on test.
      const { rows:[counts] } = await db.query<{
        duplicate_user_links:number, ambiguous_legacy_identities:number, unlinked_technical_users:number
      }>(`SELECT
        (SELECT count(*)::int FROM (SELECT user_id FROM d4u_staff_iam_binding
          WHERE user_id IS NOT NULL GROUP BY user_id HAVING count(*)>1) links) AS duplicate_user_links,
        (SELECT count(*)::int FROM (SELECT upstream_subject FROM d4u_staff_iam_binding
          WHERE issuer=$1 AND upstream_provider='feishu' AND upstream_subject IS NOT NULL
          GROUP BY upstream_subject HAVING count(*)>1) people) AS ambiguous_legacy_identities,
        (SELECT count(*)::int FROM "user" u WHERE deleted_at IS NULL
          AND email ~ '^(iam|feishu)-.*@staff[.]invalid$'
          AND NOT EXISTS (SELECT 1 FROM d4u_staff_iam_binding b WHERE b.user_id=u.id)
          AND NOT EXISTS (SELECT 1 FROM d4u_staff_iam_session s WHERE s.user_id=u.id AND revoked_at IS NULL)
        ) AS unlinked_technical_users`,[config.issuer])
      return { mode:'cleanup-dry-run',...counts }
    }
    let input: unknown
    try { input = JSON.parse(process.env.STAFF_IAM_INITIAL_GRANTS || '[]') } catch { input = null }
    const result = batch.safeParse(input)
    if (!result.success) throw Error('Invalid STAFF_IAM_INITIAL_GRANTS')
    const directory = await readDirectory(db,config)
    if (!directory.sync.departmentAccessEnabled) throw Error('A fresh trusted directory is required')
    const changed: string[] = []
    for (const {openId,...grant} of result.data) {
      const p = directory.people.get(openId)
      if (!p || p.status !== 'active') throw Error('Every administrator must be active in this app')
      const old = p.directGrant
      if (old.isSuperAdmin === grant.isSuperAdmin && grant.permissions.length === old.permissions.length &&
          grant.permissions.every(code => old.permissions.includes(code))) continue
      if (old.isSuperAdmin || old.permissions.length) throw Error('Existing grant differs. Review in staff access.')
      changed.push(openId)
      if (!apply) continue
      await saveGrant(db,config,openId,grant)
      // Do not manufacture a second binding beside a legacy row awaiting two-ID verification.
      await db.query(`INSERT INTO d4u_staff_iam_binding
        (id,issuer,upstream_provider,upstream_app_id,upstream_subject,display_name,last_login_at)
        SELECT $5,$3,$1,$2,$4,$6,NULL WHERE NOT EXISTS (SELECT 1 FROM d4u_staff_iam_binding
          WHERE issuer=$3 AND upstream_provider=$1 AND upstream_subject=$4 AND upstream_app_id IS NULL)
        ON CONFLICT DO NOTHING`,[...scopeValues(config),config.issuer,openId,randomUUID(),p.name])
      await audit(db,config,'bootstrap','employee.preauthorize',openId,grant)
    }
    if (apply && changed.length) {
      await invalidatePeople(db,config,changed)
      await bumpRevision(db,config)
    }
    return { mode:apply ? 'apply' : 'dry-run',changed:changed.length,total:result.data.length }
  })
}

export default async function run({args}: ExecArgs) {
  console.log(JSON.stringify(await bootstrap(args)))
}

if (require.main === module) {
  bootstrap(process.argv.slice(2))
    .then(result => console.log(JSON.stringify(result)))
    .catch(error => {
      console.error(error instanceof Error && !('code' in error) ? error.message : 'Staff bootstrap failed')
      process.exitCode = 1
    })
    .finally(async () => { if (process.env.DATABASE_URL) await pool().end() })
}
