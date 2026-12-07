import { Migration } from "@medusajs/framework/mikro-orm/migrations";

export class Migration20260923021151 extends Migration {

  override async up(): Promise<void> {
    this.addSql(`alter table if exists "d4u_content_record" drop constraint if exists "d4u_content_record_key_unique";`);
    this.addSql(`create table if not exists "d4u_content_record" ("id" text not null, "key" text not null, "payload" jsonb not null, "created_at" timestamptz not null default now(), "updated_at" timestamptz not null default now(), "deleted_at" timestamptz null, constraint "d4u_content_record_pkey" primary key ("id"));`);
    this.addSql(`CREATE UNIQUE INDEX IF NOT EXISTS "IDX_d4u_content_record_key_unique" ON "d4u_content_record" ("key") WHERE deleted_at IS NULL;`);
    this.addSql(`CREATE INDEX IF NOT EXISTS "IDX_d4u_content_record_deleted_at" ON "d4u_content_record" ("deleted_at") WHERE deleted_at IS NULL;`);
  }

  override async down(): Promise<void> {
    this.addSql(`drop table if exists "d4u_content_record" cascade;`);
  }

}
