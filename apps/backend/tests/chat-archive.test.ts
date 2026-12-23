import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { test } from 'node:test'
import { archiveFingerprint, archiveReader, loadChatArchive } from '../src/adapters/chat-archive'
import { chatHistory, chatMedia, parseChatQuery } from '../src/adapters/chat-history'
import { chatFiles } from '../src/adapters/chat-media'
import type { ChatSources } from '../src/adapters/chat-sources'
import { chatFixture } from './chat-fixture'

const preview = {id:'local-id',email:'customer@example.test',family:'local-session',secret:'local-only'}
const user = {...preview,audience:'customer' as const}
const staff = {...preview, audience:'staff-preview' as const, family:'storefront-preview:'+'v'.repeat(43),secret:'preview-only'}
const disabled = {threads:[],selected:null,earlier:null,messages:[]}

test('request fields cannot supply archive access and the pinned account is required', async () => {
  for (const key of ['audience','loadArchive','archive','grant']) {
    assert.throws(()=>parseChatQuery({[key]:'x'.repeat(43)}),{code:'INVALID_INPUT'})
  }
  let queried = false
  const crm = {query:async()=>{queried=true; return {rows:[]}}}
  assert.equal(await loadChatArchive(crm,user),undefined)
  assert.equal(queried,false)
})

test('a single approved Instagram history paginates exactly once and rechecks every ticket', async t => {
  const db = await chatFixture(t)
  // Synthetic texts, simultaneous timestamps, 12 old unverified replies and one
  // already verified reply. No fixture uses any customer content or live URLs.
  await db.exec(`
    INSERT INTO customers VALUES(46678,'active',NULL);
    INSERT INTO channel_accounts VALUES (5,1,'instagram'),(1,1,'instagram');
    INSERT INTO channel_conversations VALUES (50020,46678,5,1,'instagram'),(50021,46678,1,1,'instagram');
    INSERT INTO messages(id,channel_conversation_id,direction,sender_type,status,text_body)
      SELECT i,50020,'outbound','operator','sent','archive-'||i FROM generate_series(1001,1911) i;
    INSERT INTO messages(id,channel_conversation_id,text_body,timeline_at)
      SELECT 3000+i,50020,'in-'||i,'2025-05-01' FROM generate_series(1,732) i;
    INSERT INTO messages(id,channel_conversation_id,direction,sender_type,status,text_body,sent_at_verified,timeline_at)
      SELECT 4000+i,50020,'outbound','operator','sent','prior-'||i,i=1,'2025-05-02'
      FROM generate_series(1,13) i;
    INSERT INTO messages(id,channel_conversation_id,direction,sender_type,status,text_body)
      VALUES(6000,50021,'outbound','operator','sent','another channel');
    UPDATE messages SET attachment_count=1, attachments=jsonb_build_array(jsonb_build_object(
      'type',CASE WHEN id<=1061 THEN 'video' ELSE 'image' END,
      'originalUrl','https://img.3654u.top/crm/message/f'||id||CASE WHEN id<=1061 THEN '.mp4' ELSE '.jpg' END))
      WHERE id BETWEEN 1001 AND 1277;
    UPDATE messages SET attachment_count=30,attachments=(
      SELECT jsonb_agg(jsonb_build_object('type',CASE WHEN i IN (22,28) THEN 'video' ELSE 'image' END,
        'originalUrl','https://img.3654u.top/crm/message/w'||i||CASE WHEN i IN (22,28) THEN '.mp4' ELSE '.jpg' END)
        ORDER BY i) FROM generate_series(1,30) i) WHERE id=1911;
  `)
  // Rehearse bootstrap using 911 synthetic rows inside the pinned lookup span.
  await db.exec('UPDATE messages SET id=id+6589000 WHERE id BETWEEN 1001 AND 1911')
  const snapshot = await db.query<{id:string,fp:string}>(`
    SELECT m.id::text AS id,${archiveFingerprint} AS fp FROM messages m
    JOIN channel_conversations c ON c.id=m.channel_conversation_id
    WHERE m.id BETWEEN 6590001 AND 6590911 ORDER BY m.id`)
  const batch = createHash('sha256').update(snapshot.rows.map(row=>row.id+':'+row.fp).join(',')).digest('hex')
  const actor = createHash('sha256').update('support-history-v1|46678|CUS000584|'+user.id+'|'+user.email).digest('hex')
  const reader = archiveReader(actor,batch)
  const normal:ChatSources = {workspace:'1',crmId:async()=> '46678',crm:db}
  let reads = 0
  const scoped:ChatSources = {...normal,loadArchive:async(crm,account)=>{ reads++; return reader(crm,account) }}
  const base = await chatHistory(user,{},normal)
  assert.equal(base.messages.at(-1)?.text,'prior-1')
  assert.equal((await chatHistory(preview,{},scoped)).messages.at(-1)?.text,'prior-1')
  assert.equal((await chatHistory({...staff,family:'local-session'},{},scoped)).messages.at(-1)?.text,'prior-1')
  assert.deepEqual(await chatHistory(user,{},{...scoped,workspace:'2'}),disabled)
  assert.deepEqual(await chatHistory(user,{},{...scoped,crmId:async()=>null}),disabled)
  assert.deepEqual(await chatHistory(user,{},{...scoped,crmId:async()=> '42'}),disabled)
  assert.equal(reads,0)
  assert.equal((await chatHistory({...user,id:'someone-else'},{},scoped)).messages.at(-1)?.text,'prior-1')
  assert.equal((await chatHistory({...user,email:'other@example.test'},{},scoped)).messages.at(-1)?.text,'prior-1')
  assert.equal((await chatHistory({...staff,id:'other'},{},scoped)).messages.at(-1)?.text,'prior-1')
  assert.equal((await chatHistory({...staff,email:'changed@example.test'},{},scoped)).messages.at(-1)?.text,'prior-1')
  await db.exec("BEGIN; UPDATE messages SET text_body='changed' WHERE id=6590001")
  assert.equal((await chatHistory(user,{},scoped)).messages.at(-1)?.text,'prior-1')
  await db.exec("ROLLBACK; BEGIN; DELETE FROM messages WHERE id=6590001")
  assert.equal((await chatHistory(user,{},scoped)).messages.at(-1)?.text,'prior-1')
  await db.exec('ROLLBACK')
  const first = await chatHistory(user,{},scoped)
  assert.equal(first.threads.length,1)
  assert.equal(first.threads[0].instagram_handle,'custom365d')
  assert.notEqual(first.threads[0].last_at,base.threads[0].last_at)
  const last = first.messages.at(-1)!
  assert.equal(last.text,'archive-1911')
  assert.equal(last.media.length,30)
  assert.doesNotMatch(JSON.stringify(first),/3654u\.top|46678,|another channel|fingerprint|loadArchive/)
  const key = last.media[29].key
  assert.equal((await chatMedia(user,key,scoped)).url,'https://img.3654u.top/crm/message/w30.jpg')
  assert.equal((await chatMedia(user,last.media[27].key,scoped)).type,'video')
  assert.equal(await reader(db,{...user,email:'other@example.test'}),undefined)
  const hiddenTicket = {code:'MEDIA_UNAVAILABLE',status:404}
  const staffPage = await chatHistory(staff,{},scoped)
  assert.notEqual(staffPage.selected,first.selected)
  const staffKey = staffPage.messages.at(-1)!.media[29].key
  assert.equal((await chatMedia(staff,staffKey,scoped)).url,'https://img.3654u.top/crm/message/w30.jpg')
  await assert.rejects(chatMedia(staff,key,scoped),hiddenTicket)
  await assert.rejects(chatMedia(user,staffKey,scoped),hiddenTicket)
  await assert.rejects(chatMedia({...staff,family:'storefront-preview:'+'w'.repeat(43)},staffKey,scoped),hiddenTicket)
  await assert.rejects(chatHistory(staff,{thread:first.selected!,earlier:first.earlier!},scoped),{status:404})
  await assert.rejects(chatMedia(user,key,normal),hiddenTicket)
  await assert.rejects(chatMedia(preview,key,scoped),hiddenTicket)
  await assert.rejects(chatMedia({...user,family:'different'},key,scoped),hiddenTicket)
  await assert.rejects(chatMedia(user,key,{...scoped,crmId:async()=> '84001'}),hiddenTicket)
  const files = (await db.query<{attachments:unknown}>('SELECT attachments FROM messages WHERE id=6590911')).rows[0]
  assert.equal(chatFiles(files.attachments).length,20)
  const all = [...first.messages]
  let page = first, pages = 1
  while(page.earlier) {
    assert.equal(page.messages.length,30)
    assert.ok(pages<55)
    page = await chatHistory(user,{thread:first.selected!,earlier:page.earlier},scoped)
    all.push(...page.messages)
    pages++
  }
  assert.deepEqual([pages,page.messages.length,all.length,new Set(all.map(m=>m.text)).size],[55,24,1644,1644])
  assert.equal(all.filter(m=>m.side==='support').length,912)
  assert.equal(all.filter(m=>m.text?.startsWith('archive-')).length,911)
  assert.equal(all.filter(m=>m.text?.startsWith('prior-')).length,1)
  const media = all.flatMap(m=>m.media)
  assert.deepEqual([media.length,media.filter(f=>f.type==='image').length,media.filter(f=>f.type==='video').length],[307,244,63])

  // Count real statements on the warm read path. No cached history, no per-page
  // round trip for the directory and no duplicate 911-entry manifest parameter.
  let queries = 0
  const counted:ChatSources = {...scoped,crm:{query:async (sql,values) => {
    queries++
    assert.equal(values?.filter(value=>typeof value==='string' && value.length>60000).length,1)
    return db.query(sql,values)
  }}}
  const viewed:typeof all = []
  let next = await chatHistory(staff,{},counted)
  for (;;) {
    viewed.push(...next.messages)
    if (!next.earlier) break
    assert.ok(queries < 55)
    next = await chatHistory(staff,{thread:next.selected!,earlier:next.earlier},counted)
  }
  assert.equal(queries,55)
  assert.deepEqual(viewed.map(m=>[m.side,m.at,m.text,m.media.length]),all.map(m=>[m.side,m.at,m.text,m.media.length]))

  // A real receipt later on must neither duplicate the reply nor truncate its files.
  await db.exec("BEGIN; UPDATE messages SET status='delivered',delivered_at=now() WHERE id=6590911")
  const afterReceipt = (await chatHistory(user,{},scoped)).messages.filter(m=>m.text==='archive-1911')
  assert.equal(afterReceipt.length,1)
  assert.equal(afterReceipt[0].media.length,30)
  assert.equal((await chatHistory(user,{},normal)).messages.at(-1)?.media.length,20)
  await db.exec('ROLLBACK')

  for (const update of [
    "text_body='changed'","attachments='[]'","is_deleted=true","is_test=true","system_event='note'",
    "customer_suppressed=true","status='failed'","channel_conversation_id=50021",
    "timeline_at=timeline_at+interval '1 microsecond'",
  ]) {
    await db.exec('BEGIN; UPDATE messages SET '+update+' WHERE id=6590911')
    const current = await chatHistory(user,{},scoped)
    assert.equal(current.messages.at(-1)?.text,'archive-1910')
    assert.equal(current.threads.length,1)
    await assert.rejects(chatMedia(user,key,scoped),hiddenTicket)
    await assert.rejects(chatMedia(staff,staffKey,scoped),hiddenTicket)
    await db.exec('ROLLBACK')
  }
  await db.exec('UPDATE channel_conversations SET customer_id=84001 WHERE id=50020')
  assert.deepEqual(await chatHistory(user,{},scoped),disabled)
  await assert.rejects(chatMedia(user,key,scoped),hiddenTicket)
  const moved = {...scoped,crmId:async()=> '84001'}
  const thread = (await chatHistory(user,{},moved)).threads.find(r=>r.instagram_handle==='custom365d')
  assert.ok(thread)
  assert.equal((await chatHistory(user,{thread:thread.key},moved)).messages.at(-1)?.text,'prior-1')
})
