import { Migration } from '@medusajs/framework/mikro-orm/migrations'

export class Migration20261223054600 extends Migration {
  async up() {
    this.addSql(`CREATE TABLE IF NOT EXISTS public.d4u_staff_audit_log (
      id text PRIMARY KEY, occurred_at timestamptz NOT NULL DEFAULT now(), request_id text NOT NULL,
      actor_type text NOT NULL, actor_id text, actor_open_id text, actor_name text,
      source_channel text NOT NULL, cli_version text, cli_command text,
      http_method text NOT NULL, route_template text NOT NULL, action text NOT NULL,
      resource_type text, resource_id text, status_code integer NOT NULL,
      outcome text NOT NULL, duration_ms integer NOT NULL,
      safe_summary_json jsonb NOT NULL DEFAULT '{}'::jsonb, ip_hash text, user_agent text
    )`)
    for (const [name,columns] of Object.entries({
      time:'occurred_at DESC, id DESC', actor:'actor_id, occurred_at DESC',
      channel:'source_channel, occurred_at DESC', outcome:'outcome, occurred_at DESC',
      resource:'resource_type, resource_id, occurred_at DESC',
    })) this.addSql(`CREATE INDEX IF NOT EXISTS idx_staff_audit_${name} ON public.d4u_staff_audit_log (${columns})`)
  }
  async down() { /* Retain audit evidence on rollback. */ }
}
