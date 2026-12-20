export function cosFileOptions(env:NodeJS.ProcessEnv=process.env){
 for(const key of ['COS_SECRET_ID','COS_SECRET_KEY','COS_BUCKET','COS_REGION','COS_PUBLIC_URL','COS_PREFIX'])if(!env[key])throw Error(key+' is required; local media storage is disabled')
 const origin=new URL(env.COS_PUBLIC_URL!)
 if(origin.protocol!=='https:'||origin.pathname!=='/'||origin.search||origin.hash||origin.username||origin.password)throw Error('COS_PUBLIC_URL must be an HTTPS origin')
 if(!/^[a-z0-9-]+-\d+$/.test(env.COS_BUCKET!)||!/^[a-z0-9-]+$/.test(env.COS_REGION!)||!/^(?:[a-zA-Z0-9_-]+\/)+$/.test(env.COS_PREFIX!))throw Error('Invalid COS storage location')
 return {file_url:origin.origin,access_key_id:env.COS_SECRET_ID,secret_access_key:env.COS_SECRET_KEY,
  bucket:env.COS_BUCKET,region:env.COS_REGION,endpoint:`https://cos.${env.COS_REGION}.myqcloud.com`,prefix:env.COS_PREFIX,
  acl:false,additional_client_config:{forcePathStyle:false,requestChecksumCalculation:'WHEN_REQUIRED',responseChecksumValidation:'WHEN_REQUIRED'}}
}
export function imageHeaderType(data: Buffer) {
  if (data.subarray(0, 3).equals(Buffer.from([255, 216, 255]))) return 'image/jpeg'
  if (data.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))) return 'image/png'
  if (data.toString('latin1', 0, 4) === 'RIFF' && data.toString('latin1', 8, 12) === 'WEBP') return 'image/webp'
  if (/^GIF8[79]a$/.test(data.toString('latin1', 0, 6))) return 'image/gif'
  return null
}

export function reviewMediaType(data: Buffer) {
  if (!Buffer.isBuffer(data) || data.length < 12 || data.length > 10 * 1024 * 1024) return null
  const mimeType = imageHeaderType(data)
  if (mimeType) return { ext: mimeType === 'image/jpeg' ? 'jpg' : mimeType.slice(6), type: 'image', mimeType }
  if (data.toString('latin1', 4, 8) === 'ftyp' && /^(isom|iso2|mp4[12]|avc1|M4V )$/.test(data.toString('latin1', 8, 12)))
    return { ext: 'mp4', type: 'video', mimeType: 'video/mp4' }
  return null
}
