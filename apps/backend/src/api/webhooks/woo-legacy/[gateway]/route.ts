import type { MedusaRequest, MedusaResponse } from '@medusajs/framework/http'
import { legacyGatewayResult } from '../../../../lib/woo-legacy-notices'

export const AUTHENTICATE=false
export async function POST(req:MedusaRequest,res:MedusaResponse){
  res.setHeader('Cache-Control','no-store')
  res.setHeader('Referrer-Policy','no-referrer')
  if(process.env.WOO_LEGACY_WEBHOOKS_ENABLED==='false')return res.sendStatus(404)
  try{
    const path=await legacyGatewayResult(req)
    if(path)return res.redirect(303,path)
    return res.status(200).type('text/plain').send('receive-ok')
  }catch{
    if (req.scope?.resolve) {
      req.scope.resolve('logger').warn('Legacy gateway receipt rejected or not yet confirmed.')
    } else {
      console.warn('Legacy gateway receipt rejected or not yet confirmed.')
    }
    return res.status(400).type('text/plain').send('notification-rejected')
  }
}
export async function GET(req:MedusaRequest,res:MedusaResponse){
  if(!req.params.gateway.endsWith('-return'))return res.sendStatus(405)
  return POST(req,res)
}
