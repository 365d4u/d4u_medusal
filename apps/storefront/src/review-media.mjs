import express from 'express'

const legacyName=/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}\.(jpg|png|webp|gif|mp4)$/
const cosLegacy=/^https:\/\/img\.365d4u\.com\/c365\/medusa\/(test|production)\/?$/
const r2Legacy=/^https:\/\/img\.3654u\.top\/(test_c365|c365)\/medusa\/?$/

export function mountReviewMedia(app,{backend,publishableKey,legacyMediaBase,legacyMediaFiles,environment}){
 const verifiedFiles=legacyMediaFiles===undefined?undefined:new Set(legacyMediaFiles.split(',').map(name=>name.trim()))
 const cos=cosLegacy.exec(legacyMediaBase??''),r2=r2Legacy.exec(legacyMediaBase??'')
 const acceptableCos=cos?.[0]===legacyMediaBase&&!!cos&&(!environment||cos[1]===environment)
 const acceptableR2=r2?.[0]===legacyMediaBase&&!!r2&&!!verifiedFiles&&environment===(r2[1]==='test_c365'?'test':'production')
 const legacyBase=acceptableCos||acceptableR2?legacyMediaBase.replace(/\/?$/,'/'):undefined
 app.get('/review-media/:name',async(req,res)=>{
  const name=req.params.name,match=legacyName.exec(name)
  if(!legacyBase||!match||match[0]!==name)return res.sendStatus(404)
  const target=legacyBase+'legacy-reviews/'+name
  if(verifiedFiles){
   if(!verifiedFiles.has(name))return res.sendStatus(404)
  }else{
   try{
    const media=await fetch(target,{method:'HEAD',redirect:'manual',signal:AbortSignal.timeout(4000)})
    if(!media.ok||!media.headers.get('content-type')?.startsWith(match[1]==='mp4'?'video/':'image/'))return res.sendStatus(404)
   }catch{return res.sendStatus(502)}
  }
  res.redirect(302,target)
 })
 mountReviewMediaUpload(app,{backend,publishableKey})
}

export function mountReviewMediaUpload(app,{backend,publishableKey}){
 app.post('/api/review-video-upload',express.json({limit:'4kb'}),async(req,res)=>{
  res.set('Cache-Control','no-store')
  const {action,bytes,receipt}=req.body??{}
  const command=action==='prepare'&&Number.isSafeInteger(bytes)?{action,bytes}
   :action==='complete'&&typeof receipt==='string'&&receipt.length<=560?{action,receipt}:null
  if(!command)return res.status(400).json({message:'Invalid review video upload.'})
  try{
   const result=await fetch(backend+'/store/review-video-upload',{
    method:'POST',headers:{'Content-Type':'application/json','x-publishable-api-key':publishableKey},
    body:JSON.stringify(command),signal:AbortSignal.timeout(40_000),
   })
   const data=await result.json()
   const status=result.ok?200:[400,409,413,429,503].includes(result.status)?result.status:502
   return res.status(status).json(data)
  }catch{return res.status(502).json({message:'R2 video upload could not be confirmed. Please try again.'})}
 })
 app.post('/api/review-media',express.raw({type:'application/octet-stream',limit:'10mb'}),async(req,res)=>{
  if(!Buffer.isBuffer(req.body))return res.status(400).json({message:'Please choose an image or MP4 video.'})
  try{
   const result=await fetch(backend+'/store/review-media',{method:'POST',headers:{'Content-Type':'application/octet-stream','x-publishable-api-key':publishableKey},body:req.body,signal:AbortSignal.timeout(60000)})
   if(!result.ok)return res.status(result.status===400||result.status===413?result.status:502).json({message:'Media upload failed. Please use JPG, PNG, WebP, GIF or MP4, up to 10 MB.'})
   res.json(await result.json())
  }catch{res.status(502).json({message:'Media upload failed. Please try again.'})}
 })
}
