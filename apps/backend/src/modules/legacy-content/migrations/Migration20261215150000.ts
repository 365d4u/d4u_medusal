import { Migration } from '@medusajs/framework/mikro-orm/migrations'

export class Migration20261215150000 extends Migration {
  override async up() {
    // Before strict moderation, imports with a falsy status were already public.
    // Stamp only those historical rows once, preserving order and explicit decisions.
    this.addSql(`UPDATE d4u_content_record c SET payload=jsonb_set(payload,'{reviews}',(
      SELECT jsonb_agg(CASE WHEN jsonb_typeof(review)='object' AND
        (review->'status' IS NULL OR review->'status' IN ('null','false','0','""'))
        THEN review || '{"status":"approved"}'::jsonb ELSE review END ORDER BY position)
      FROM jsonb_array_elements(c.payload->'reviews') WITH ORDINALITY AS r(review,position)
    )), updated_at=now()
    WHERE key IN ('reviews','product-reviews') AND deleted_at IS NULL
      AND jsonb_typeof(payload->'reviews')='array' AND payload->'reviews' <> '[]'::jsonb`)
  }

  override async down() {
    // Old readers already recognize explicit approvals. Do not undo later decisions.
  }
}
