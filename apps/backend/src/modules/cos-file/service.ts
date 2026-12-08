import {resolveS3FileService} from '../../lib/medusa-file-providers'
import {DeleteObjectCommand} from '@aws-sdk/client-s3'
import type {FileTypes} from '@medusajs/framework/types'

const S3FileService=resolveS3FileService()

export default class CosFileProvider extends S3FileService {
 static identifier='cos'
 async delete(files:FileTypes.ProviderDeleteFileDTO|FileTypes.ProviderDeleteFileDTO[]){
  const items=Array.isArray(files)?files:[files],prefix=this.config_.prefix
  // This bucket is shared with WordPress. Never delete outside this deployment.
  if(!prefix||items.some(file=>!file.fileKey.startsWith(prefix)||file.fileKey.split('/').some(part=>part==='.'||part==='..')))throw Error('File is outside this COS deployment')
  // COS requires Content-MD5 for multi-object deletion; recent AWS SDK versions
  // use a different checksum. Single-object deletion needs no XML body/checksum.
  // Unlike the default provider, propagate errors instead of reporting success.
  for(const file of items)await this.client_.send(new DeleteObjectCommand({Bucket:this.config_.bucket,Key:file.fileKey}))
 }
}
