import { Migration } from '@medusajs/framework/mikro-orm/migrations'

export class Migration20261228095100 extends Migration {
  override async up() {
    this.addSql(`CREATE TABLE IF NOT EXISTS public.d4u_site_behavior_event (
      id text PRIMARY KEY,
      environment text NOT NULL CHECK (environment IN ('test','production')),
      event_key text NOT NULL,
      event_name text NOT NULL CHECK (event_name IN ('page_view','inquiry_click','module_view','next_page','contact_other')),
      occurred_at timestamptz NOT NULL,
      created_at timestamptz NOT NULL DEFAULT now(),
      anonymous_id text, session_id text, sequence integer CHECK (sequence >= 0),
      landing_page text, page_path text NOT NULL,
      page_version text, component_id text, rule_version text,
      action text CHECK (action IN ('click','open_panel','copy','view','navigate')),
      channel text CHECK (channel IN ('sms','whatsapp','instagram','messenger','phone','email','social','unknown')),
      target_type text CHECK (target_type IN ('direct_chat','social_profile','live_stream','video','panel_open','copy','phone','email','unknown')),
      is_valid_inquiry_click boolean NOT NULL DEFAULT false,
      ad_account_id text, ad_id text, adset_id text, campaign_id text,
      utm_source text, utm_medium text, utm_campaign text, utm_content text, utm_term text,
      attribution_match_type text CHECK (attribution_match_type IN ('exact_ad','utm_unique','organic','conflict','missing')),
      attribution_conflict_reason text, visit_kind text CHECK (visit_kind IN ('ad','organic')),
      duplicate_count integer NOT NULL DEFAULT 0
    )`)
    this.addSql(`CREATE UNIQUE INDEX IF NOT EXISTS d4u_behavior_operation
      ON public.d4u_site_behavior_event (environment,event_key)`)
    for (const [name,columns] of Object.entries({
      time:'occurred_at', ad:'ad_account_id,ad_id,occurred_at', visitor:'anonymous_id,occurred_at',
      landing:'landing_page,occurred_at', session:'session_id,sequence',
    })) this.addSql(`CREATE INDEX IF NOT EXISTS d4u_behavior_${name}
      ON public.d4u_site_behavior_event (environment,${columns})`)
  }

  override async down() { /* Preserve the immutable event history on application rollback. */ }
}
