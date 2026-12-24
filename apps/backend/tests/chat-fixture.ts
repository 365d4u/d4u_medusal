import type { TestContext } from 'node:test'
import { PGlite } from '@electric-sql/pglite'

export async function chatFixture(t: TestContext) {
  const db = new PGlite()
  t.after(()=>db.close())
  await db.exec(chatFixtureSql)
  return db
}

export const chatFixtureSql = `
    CREATE TABLE customers(id bigint,status text,merged_into_customer_id bigint);
    INSERT INTO customers VALUES (84001,'active',NULL),(84002,'active',NULL);
    CREATE TABLE channel_accounts(id bigint,workspace_id bigint,channel text);
    INSERT INTO channel_accounts VALUES (31,1,'instagram'),(32,1,'whatsapp'),(33,2,'instagram');
    CREATE TABLE channel_conversations(id bigint,customer_id bigint,channel_account_id bigint,
      workspace_id bigint,channel text,merged_into_customer_id bigint);
    INSERT INTO channel_conversations VALUES (68001,84001,31,1,'instagram',NULL),
      (68002,84001,32,1,'whatsapp',NULL),(68003,84002,31,1,'instagram',NULL),
      (68004,84001,33,2,'instagram',NULL),(68005,84001,31,1,'unsupported',NULL);
    CREATE TABLE messages(id bigint,channel_conversation_id bigint,
      direction text DEFAULT 'inbound',sender_type text DEFAULT 'contact',status text DEFAULT 'received',
      kind text DEFAULT 'text',timeline_at timestamptz DEFAULT '2026-01-01 00:00:00.000125Z',text_body text,
      attachments jsonb DEFAULT '[]',attachment_count int DEFAULT 0,system_event text,customer_suppressed boolean DEFAULT false,
      is_deleted boolean DEFAULT false,is_test boolean DEFAULT false,deleted_at timestamptz,
      sent_at_verified boolean DEFAULT false,read_at timestamptz,delivered_at timestamptz);
    INSERT INTO messages(id,channel_conversation_id,text_body)
      SELECT i,68001,'visible-'||i FROM generate_series(1,31) i;
    INSERT INTO messages(id,channel_conversation_id,text_body,timeline_at) VALUES
      (90,68001,'first','2026-01-01 00:00:00.000124Z'),
      (91,68002,'second channel','2025-12-01'),
      (92,68003,'private owner','2026-02-01'),(93,68004,'private workspace','2026-02-01'),
      (94,68005,'private conversation','2026-02-01');
    INSERT INTO messages(id,channel_conversation_id,direction,sender_type,status,sent_at_verified,text_body)
      VALUES (32,68001,'outbound','operator','sent',true,'support reply'),
        (33,68001,'outbound','operator','failed',true,'private failed'),
        (34,68001,'outbound','operator','sent',false,'private unverified'),
        (35,68001,'inbound','operator','received',false,'private internal');
    INSERT INTO messages(id,channel_conversation_id,kind,attachment_count) VALUES(36,68001,'image',1);
    INSERT INTO messages(id,channel_conversation_id,text_body)
      SELECT i,68001,'private-'||i FROM generate_series(40,45) i;
    UPDATE messages SET attachments='[{"type":"image","originalUrl":"https://img.3654u.top/crm/message/demo.jpg"},{"type":"video","originalUrl":"https://img.3654u.top/crm-inbox-video/video.mp4"}]' WHERE id=36;
    UPDATE messages SET is_deleted=true WHERE id=40;
    UPDATE messages SET deleted_at=now() WHERE id=41;
    UPDATE messages SET is_test=true WHERE id=42;
    UPDATE messages SET customer_suppressed=true WHERE id=43;
    UPDATE messages SET system_event='event' WHERE id=44;
    UPDATE messages SET kind='note' WHERE id=45;
  `
