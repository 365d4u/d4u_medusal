import {randomUUID} from 'node:crypto'
import {database} from '../modules/payment-shared/security'

// Historical customer credential migration. Staff provisioning moved to bootstrap-staff-iam-admins.
export default async function initializeStaffAccess(){
 if (process.env.STAFF_BOOTSTRAP_EMAIL || process.env.MIGRATE_CUSTOMER_CREDENTIALS !== 'true')
   throw new Error('Email bootstrap retired. Use bootstrap-staff-iam-admins. For customer migration only set MIGRATE_CUSTOMER_CREDENTIALS=true.')
 const client=await database(process.env.DATABASE_URL!).connect()
 try{
  await client.query('BEGIN')
  const {rows}=await client.query(`SELECT p.*,a.app_metadata FROM provider_identity p JOIN auth_identity a ON a.id=p.auth_identity_id WHERE p.provider='emailpass' AND p.deleted_at IS NULL AND a.deleted_at IS NULL AND a.app_metadata->>'customer_id' IS NOT NULL FOR UPDATE OF p,a`)
  for(const row of rows){
   if(!row.app_metadata.user_id){
    await client.query(`UPDATE provider_identity SET provider='customer-emailpass',updated_at=now() WHERE id=$1`,[row.id])
   }else{
    // A historic mixed actor identity is split while preserving both passwords.
    const identity='authid_'+randomUUID()
    await client.query(`INSERT INTO auth_identity(id,app_metadata,created_at,updated_at) VALUES($1,$2,now(),now())`,[identity,JSON.stringify({customer_id:row.app_metadata.customer_id})])
    await client.query(`INSERT INTO provider_identity(id,entity_id,provider,auth_identity_id,provider_metadata,user_metadata,created_at,updated_at) VALUES($1,$2,'customer-emailpass',$3,$4,$5,now(),now())`,['authprov_'+randomUUID(),row.entity_id,identity,row.provider_metadata,row.user_metadata])
    await client.query(`UPDATE auth_identity SET app_metadata=app_metadata-'customer_id',updated_at=now() WHERE id=$1`,[row.auth_identity_id])
   }
  }
  await client.query('COMMIT')
  console.log(JSON.stringify({customer_credentials_migrated:rows.length}))
 }catch(e){await client.query('ROLLBACK');throw e}finally{client.release()}
}
