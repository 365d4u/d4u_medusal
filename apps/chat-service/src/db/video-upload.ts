import type { PoolClient, QueryResultRow } from 'pg'
import { liveChatUploadType } from '../contracts'

export function outputKey(upload:QueryResultRow) {
  return 'live-chat-private/transcoded/'+upload.medusa_customer_id+'/'+upload.id+'.mp4'
}

export function waiting(upload:QueryResultRow) {
  return upload.transcode_status==='pending' || upload.transcode_status==='processing'
}

// Both signed URL lifetimes and all attachment snapshots must refer to the same variant.
export function playable(upload:QueryResultRow) {
  if (upload.transcode_status!=='ready') return upload
  if (upload.transcoded_object_key!==outputKey(upload)) throw Error('Invalid private video key')
  const stem = upload.file_name.replace(/\.[^.]*$/,'').slice(0,251).toWellFormed()
  return {...upload,object_key:upload.transcoded_object_key,mime_type:upload.transcoded_mime_type,
    size_bytes:upload.transcoded_size_bytes,file_name:(stem || 'video')+'.mp4'}
}

export function attachment(upload:QueryResultRow,enabled:boolean) {
  const m = playable(upload)
  const type = liveChatUploadType(m.mime_type)
  return {uploadId:m.id,type,mimeType:m.mime_type,sizeBytes:m.size_bytes,
    ...(m.transcode_status==='ready' ? {fileName:m.file_name} : {}),
    ...(type==='video' && (enabled || m.transcode_status!=='not_needed') ?
      {mediaState:waiting(m)?'pending':'ready'} : {})}
}

export async function scheduleVideo(tx:PoolClient,id:string,delay:number) {
  // Replacing the current locked job creates the next attempt with a fresh
  // budget. Neither a busy processor nor normal polling burns a retry.
  await tx.query(`SELECT graphile_worker.add_job('transcode_chat_video',
      json_build_object('id',id),queue_name:='video:'||id,job_key:='video:'||id,
      run_at:=least(transcode_deadline_at,clock_timestamp()+make_interval(secs=>$2)))
    FROM chat_media_uploads WHERE id=$1`,[id,delay])
}
