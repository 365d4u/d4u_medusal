import { Migration } from '@medusajs/framework/mikro-orm/migrations'

export class Migration20261220180000 extends Migration {
  async up() {
    this.addSql(`CREATE TABLE IF NOT EXISTS d4u_staff_directory_state (
      upstream_provider text NOT NULL, upstream_app_id text NOT NULL,
      revision uuid NOT NULL DEFAULT gen_random_uuid(), directory_fresh boolean NOT NULL DEFAULT false,
      snapshot_at timestamptz, content_hash text, last_synced_at timestamptz, last_trusted_at timestamptz,
      next_sync_at timestamptz, manual_sync_after timestamptz, last_error text, failures int NOT NULL DEFAULT 0,
      PRIMARY KEY(upstream_provider,upstream_app_id)
    )`)
    this.addSql(`CREATE TABLE IF NOT EXISTS d4u_staff_directory_department (
      upstream_provider text NOT NULL, upstream_app_id text NOT NULL, id text NOT NULL, name text NOT NULL,
      parent_id text, direct_member_count int NOT NULL, total_member_count int NOT NULL,
      PRIMARY KEY(upstream_provider,upstream_app_id,id)
    )`)
    this.addSql(`CREATE TABLE IF NOT EXISTS d4u_staff_directory_employee (
      upstream_provider text NOT NULL, upstream_app_id text NOT NULL, open_id text NOT NULL,
      name text, avatar_url text, memberships_known boolean NOT NULL DEFAULT false,
      listed boolean NOT NULL DEFAULT false, departed boolean NOT NULL DEFAULT false,
      PRIMARY KEY(upstream_provider,upstream_app_id,open_id), CHECK (NOT (listed AND departed))
    )`)
    this.addSql(`CREATE TABLE IF NOT EXISTS d4u_staff_directory_membership (
      upstream_provider text NOT NULL, upstream_app_id text NOT NULL, open_id text NOT NULL, department_id text NOT NULL,
      PRIMARY KEY(upstream_provider,upstream_app_id,open_id,department_id),
      FOREIGN KEY(upstream_provider,upstream_app_id,open_id)
        REFERENCES d4u_staff_directory_employee(upstream_provider,upstream_app_id,open_id),
      FOREIGN KEY(upstream_provider,upstream_app_id,department_id)
        REFERENCES d4u_staff_directory_department(upstream_provider,upstream_app_id,id)
    )`)
    this.addSql(`ALTER TABLE d4u_staff_iam_binding
      ADD COLUMN IF NOT EXISTS upstream_app_id text,
      ADD COLUMN IF NOT EXISTS permission_version integer NOT NULL DEFAULT 1,
      ALTER COLUMN subject DROP NOT NULL, ALTER COLUMN last_login_at DROP NOT NULL,
      DROP CONSTRAINT IF EXISTS d4u_staff_iam_binding_issuer_subject_key`)
    // Legacy bindings have no verified app scope. Never infer it from a user or email.
    // Ambiguous legacy user links must be reviewed before migration, never silently merged.
    this.addSql(`CREATE UNIQUE INDEX IF NOT EXISTS staff_binding_open_id
      ON d4u_staff_iam_binding(issuer,upstream_provider,upstream_app_id,upstream_subject)`)
    this.addSql(`CREATE UNIQUE INDEX IF NOT EXISTS staff_binding_subject
      ON d4u_staff_iam_binding(issuer,subject) WHERE subject IS NOT NULL`)
    this.addSql(`CREATE UNIQUE INDEX IF NOT EXISTS staff_binding_user ON d4u_staff_iam_binding(user_id)`)
    this.addSql(`ALTER TABLE d4u_staff_iam_session ADD COLUMN IF NOT EXISTS applications jsonb NOT NULL DEFAULT '[]'`)
    this.addSql(`CREATE INDEX IF NOT EXISTS staff_session_user ON d4u_staff_iam_session(user_id) WHERE revoked_at IS NULL`)
    this.addSql(`CREATE TABLE IF NOT EXISTS d4u_staff_role (
      upstream_provider text NOT NULL, upstream_app_id text NOT NULL, id text NOT NULL,
      name text NOT NULL, description text NOT NULL, PRIMARY KEY(upstream_provider,upstream_app_id,id),
      UNIQUE(upstream_provider,upstream_app_id,name)
    )`)
    for (const [table, fields, key] of [
      ['permission','permission_code text NOT NULL','permission_code'],
      ['subject',"subject_type text NOT NULL CHECK(subject_type IN ('person','department')), subject_id text NOT NULL",
        'subject_type,subject_id'],
    ]) {
      this.addSql(`CREATE TABLE IF NOT EXISTS d4u_staff_role_${table} (
        upstream_provider text NOT NULL, upstream_app_id text NOT NULL, role_id text NOT NULL, ${fields},
        PRIMARY KEY(upstream_provider,upstream_app_id,role_id,${key}),
        FOREIGN KEY(upstream_provider,upstream_app_id,role_id)
          REFERENCES d4u_staff_role(upstream_provider,upstream_app_id,id) ON DELETE CASCADE
      )`)
    }
    this.addSql(`CREATE INDEX IF NOT EXISTS staff_subject_target ON d4u_staff_role_subject
      (upstream_provider,upstream_app_id,subject_type,subject_id)`)
    this.addSql(`CREATE TABLE IF NOT EXISTS d4u_staff_direct_grant (
      upstream_provider text NOT NULL, upstream_app_id text NOT NULL, open_id text NOT NULL,
      is_super_admin boolean NOT NULL DEFAULT false, permissions text[] NOT NULL DEFAULT '{}',
      PRIMARY KEY(upstream_provider,upstream_app_id,open_id)
    )`)
    this.addSql(`CREATE TABLE IF NOT EXISTS d4u_staff_access_audit (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(), created_at timestamptz NOT NULL DEFAULT now(),
      upstream_provider text NOT NULL, upstream_app_id text NOT NULL, actor_id text, action text NOT NULL,
      target_id text, details jsonb NOT NULL DEFAULT '{}'
    )`)
  }

  async down() {
    // Preserve grants, identity history and revocation records across application rollbacks.
  }
}
