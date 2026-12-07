import type { ExecArgs } from "@medusajs/framework/types"
import { database } from "../modules/payment-shared/security"
export default async function setOrderNumberStart(_args:ExecArgs){
  const client=await database(process.env.DATABASE_URL!).connect()
  try{await client.query('BEGIN');await client.query('LOCK TABLE "order" IN ACCESS EXCLUSIVE MODE')
    const sequence=(await client.query(`SELECT pg_get_serial_sequence('"order"','display_id') AS sequence`)).rows[0].sequence
    if(!/^[a-z_]+\.[a-z_]+$/.test(sequence))throw new Error('Unexpected order sequence')
    const current=(await client.query(`SELECT last_value,is_called FROM ${sequence}`)).rows[0]
    const max=Number((await client.query('SELECT COALESCE(MAX(display_id),0) AS max FROM "order"')).rows[0].max)
    const next=Math.max(200000,max+1,Number(current.last_value)+(current.is_called?1:0))
    await client.query('SELECT setval($1::regclass,$2,false)',[sequence,next]);await client.query('COMMIT')
    console.log(`Next new Medusa order number: ${next}. Existing order numbers preserved.`)
  }catch(error){await client.query('ROLLBACK');throw error}finally{client.release()}
}
