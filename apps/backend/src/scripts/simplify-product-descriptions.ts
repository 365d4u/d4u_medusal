import fs from 'node:fs'
import type {ExecArgs} from '@medusajs/framework/types'
import {Modules} from '@medusajs/framework/utils'

export default async function simplify({container}:ExecArgs){
 if(process.env.BUSINESS_ENVIRONMENT!=='test')throw Error('Description migration is restricted to the test store')
 const service:any=container.resolve(Modules.PRODUCT)
 const products=await service.listProducts({}, {select:['id','title','description','metadata'],take:10000})
 const file=process.env.DESCRIPTION_MIGRATION_FILE
 if(!file){
  fs.writeFileSync('/var/www/d4u_medusa/shared/description-before.json',JSON.stringify(products),{mode:0o600})
  console.log(JSON.stringify({exported:products.length}));return
 }
 const updates=JSON.parse(fs.readFileSync(file,'utf8'));let updated=0
 for(const update of updates){
  const current=await service.retrieveProduct(update.id)
  if(current.description===update.text)continue
  if(current.description!==update.original)throw Error('Description changed since export: '+update.id)
  await service.updateProducts(update.id,{description:update.text,metadata:{...current.metadata,description_migration:{html:update.original,text:update.text}}})
  updated++
 }
 for(const update of updates){
  const current=await service.retrieveProduct(update.id)
  if(current.description!==update.text||current.metadata?.description_migration?.html!==update.original)throw Error('Description verification failed: '+update.id)
 }
 console.log(JSON.stringify({updated,environment:'test',originals_preserved:true}))
}
