import * as native from '@medusajs/medusa/api/admin/uploads/route'
import { probeDisplaySize } from '../../../shared/contracts/media-probe'

// Native multipart uploads already have a bounded, random-access source in
// memory. Keep the Medusa workflow and authorization, and enrich its result.
export const POST: typeof native.POST = async (req,res) => {
  const { files = [] } = req as typeof req & {files?:{buffer:Buffer}[]}
  const dimensions = await Promise.all(files.map(async file=>{
    const data = file.buffer
    if (!Buffer.isBuffer(data)) return null
    return probeDisplaySize(async (offset,length)=>({
      bytes:data.subarray(offset,offset+length),total:data.length,
    }))
  }))
  const response = Object.create(res)
  response.status = (code:number)=>{ res.status(code); return response }
  response.json = body=>res.json({...body,files:body.files.map((file,index)=>({
    ...file,...(dimensions[index] ?? {width:null,height:null}),
  }))})
  await native.POST(req,response)
}
