import { accountActor, accountEndpoint } from '../../../../../../lib/account-http'

// The /store/account/orders middleware authenticates and checks bearer revocation.
export const AUTHENTICATE=false
export const GET=accountEndpoint((service,req)=>{
  const id=accountActor(req)
  const meta=req.auth_context.app_metadata
  return service.unifiedOrders(id,meta?.d4u_account_access===true?meta.d4u_family_id:undefined,
    {query:req.query,id:req.params.id})
})
