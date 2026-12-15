import { feedbackActor } from '../../../lib/feedback-access'
import type {AuthenticatedMedusaRequest,MedusaResponse} from '@medusajs/framework/http'
import {Modules} from '@medusajs/framework/utils'
import {randomUUID} from 'node:crypto'
import {reviewMediaType} from '../../../lib/cos-media'

export async function POST(req:AuthenticatedMedusaRequest,res:MedusaResponse){
 if (!await feedbackActor(req,res,'media')) return
 const data=req.body as Buffer,format=reviewMediaType(data)
 if(!format)return res.status(400).json({message:'Supported formats: JPG, PNG, WebP, GIF and MP4; maximum 10 MB per file.'})
 try{
  // The File Module handles both storefront review and admin media uploads.
  const file=await req.scope.resolve(Modules.FILE).createFiles({filename:'review-'+randomUUID()+'.'+format.ext,mimeType:format.mimeType,content:data.toString('base64'),access:'public'})
  res.json({url:file.url,type:format.type})
 }catch{res.status(502).json({message:'Media upload failed. Please try again.'})}
}
