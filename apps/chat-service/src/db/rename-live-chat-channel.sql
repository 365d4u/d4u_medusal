-- The schema transaction and advisory lock cover the constraint swap and data update.
DO $migration$
DECLARE
  old_check name;
BEGIN
  IF EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid='chat_messages'::regclass
    AND conname='chat_messages_live_chat_channel_check' AND contype='c' AND convalidated) THEN
    RETURN;
  END IF;

  -- Match only legacy channel checks, including installations with a custom constraint name.
  FOR old_check IN
    SELECT c.conname FROM pg_constraint c
    JOIN pg_attribute a ON a.attrelid=c.conrelid AND a.attname='channel'
    WHERE c.conrelid='chat_messages'::regclass AND c.contype='c'
      AND c.conkey=ARRAY[a.attnum] AND position('web_live_chat' in pg_get_constraintdef(c.oid))>0
  LOOP
    EXECUTE format('ALTER TABLE chat_messages DROP CONSTRAINT %I',old_check);
  END LOOP;

  UPDATE chat_messages SET channel='live_chat' WHERE channel='web_live_chat';
  ALTER TABLE chat_messages ADD CONSTRAINT chat_messages_live_chat_channel_check
    CHECK (channel IN ('live_chat','whatsapp','instagram','imessage','facebook','email','apple_messages'));
END
$migration$;
