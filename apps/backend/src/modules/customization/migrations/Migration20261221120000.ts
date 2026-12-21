import { Migration } from '@medusajs/framework/mikro-orm/migrations'

export class Migration20261221120000 extends Migration {
  override async up() {
    // Existing installations have an inline, PostgreSQL-named CHECK. Restrict
    // lookup to the single-column target enum, leaving unrelated checks intact.
    this.addSql(`DO $$
    DECLARE old_name text;
    BEGIN
      FOR old_name IN
        SELECT c.conname FROM pg_constraint c
        JOIN pg_attribute a ON a.attrelid=c.conrelid AND a.attname='target_type'
        WHERE c.conrelid='d4u_payment_contact'::regclass AND c.contype='c'
          AND c.conkey=ARRAY[a.attnum]
          AND pg_get_constraintdef(c.oid) LIKE '%target_type = ANY (ARRAY[%''invoice''%''cart''%])%'
      LOOP
        EXECUTE format('ALTER TABLE d4u_payment_contact DROP CONSTRAINT %I',old_name);
      END LOOP;
      ALTER TABLE d4u_payment_contact ADD CONSTRAINT chk_d4u_payment_contact_target_type
        CHECK (target_type IN ('invoice', 'cart', 'payment_card'));
    END $$;`)
  }

  override async down() {
    // Older application versions can ignore card contacts. Keep all frozen records.
  }
}
