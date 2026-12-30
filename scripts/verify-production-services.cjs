// Read-only connectivity checks. Never emits a business notification or charge.
const fs=require('fs'),assert=require('node:assert/strict'),root='/data/d4u_medusal';

function buildVerifySmtpOptions(env=process.env){
 const host=(env.PAID_SMTP_HOST||'').trim();
 const from=(env.PAID_SMTP_FROM||'').trim();
 const user=(env.PAID_SMTP_USER||'').trim();
 const hasPass=Boolean((env.PAID_SMTP_PASSWORD||'').trim());
 if(!host)throw new Error('PAID_SMTP_HOST is required');
 if(Boolean(user)!==hasPass)throw new Error('PAID_SMTP_USER and PAID_SMTP_PASSWORD must either both be set or both be empty');
 const explicitEhlo=(env.PAID_SMTP_EHLO_NAME||'').trim();
 const at=from.lastIndexOf('@');
 const fromDomain=at>0&&at<from.length-1?from.slice(at+1).trim().toLowerCase():'';
 const ehlo=explicitEhlo&&!/[\s\r\n]/.test(explicitEhlo)
  ?explicitEhlo
  :(/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+$/i.test(fromDomain)?fromDomain:'');
 const options={
  host,
  port:Number((env.PAID_SMTP_PORT||'').trim()||465),
  secure:(env.PAID_SMTP_SECURE||'').trim()!=='false',
  requireTLS:true,
  ...(ehlo?{name:ehlo}:{}),
  ...(user?{auth:{user,pass:env.PAID_SMTP_PASSWORD}}:{}),
  connectionTimeout:10000,
  greetingTimeout:10000,
  socketTimeout:20000,
 };
 return {auth_mode:user?'smtp_auth':'ip_relay_tls',options};
}

module.exports={buildVerifySmtpOptions};

if(require.main===module){
 const {Client}=require(root+'/apps/backend/node_modules/pg');
 (async()=>{
  const db=new Client({connectionString:process.env.DATABASE_URL});await db.connect();
  const report={};
  try{
   report.native_orders=(await db.query('SELECT count(*)::int n FROM "order" WHERE deleted_at IS NULL')).rows[0].n;
   report.notification_tasks=(await db.query("SELECT count(*)::int n FROM d4u_content_record WHERE key LIKE 'paid-notification:%' AND deleted_at IS NULL")).rows[0].n;
   const sequence=(await db.query("SELECT pg_get_serial_sequence('\"order\"','display_id') seq")).rows[0].seq;assert.match(sequence,/^[a-z_]+\.[a-z_]+$/);
   const seq=(await db.query('SELECT last_value,is_called FROM '+sequence)).rows[0];report.next_order_number=Number(seq.last_value)+(seq.is_called?1:0);
   report.providers=(await db.query('SELECT id FROM payment_provider WHERE is_enabled=true')).rows.map(r=>r.id);
   assert.ok(!report.providers.some(p=>p.includes('applepay')));
  }finally{await db.end()}
  const {auth_mode,options}=buildVerifySmtpOptions(process.env);
  report.auth_mode=auth_mode;
  const mail=require(root+'/apps/backend/node_modules/nodemailer').createTransport(options);
  try{report.smtp_authentication=await mail.verify()}finally{mail.close()}
  await require('./paid-queue-readiness.cjs').checkPaidQueue(process.env,'order_paid');report.production_queue_exists=true;
  fs.writeFileSync(root+'/shared/production-readiness-verification.json',JSON.stringify(report,null,2),{mode:0o600});console.log(JSON.stringify(report));
 })().catch(e=>{console.error(e.message);process.exit(1)});
}
