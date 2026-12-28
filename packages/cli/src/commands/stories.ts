import { execFile } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { promisify } from 'node:util'
import { StoryIdSchema, StoryItemsSchema, StoryPlacementSchema, StoryVideoUrlSchema, StoryPosterUrlSchema,
  StoriesPrependRequestSchema, type StoriesDetailResponse, type StoryPlacement,
  type StoriesMediaPrepareResponse, type StoriesMediaCompleteResponse } from '../../../contracts/src/stories'
import { api, output, readJson, type Api } from '../runtime'
import { ffmpeg, ffprobe, MiB, sharp } from '../media/spec'
import { outputDimensions } from '../media/encode'

const locks = ['placement','expected-revision','expected-live-version']
export const storiesFlags = {
  'stories list':[], 'stories get':['placement','draft'], 'stories validate':['placement'],
  'stories media upload':['placement','video','poster','id','no-compress'],
  'stories prepend':[...locks,'publish','dry-run','idempotency-key'], 'stories draft':locks,
  'stories revoke':locks, 'stories publish':locks, 'stories rollback':[...locks,'release-version'],
  'stories diff':['placement'], 'stories history':['placement'],
}
type Options = Record<string,string|boolean|undefined>
const exec = promisify(execFile)

function localFile(value:unknown) {
  if (typeof value !== 'string' || !statSync(value,{throwIfNoEntry:false})?.isFile())
    throw Error('Provide local --video and --poster files')
  return resolve(value)
}
async function put(client:Api, placement:StoryPlacement, kind:'video'|'poster', data:Buffer) {
  const content_type = kind === 'video' ? 'video/mp4' : 'image/webp'
  const { upload_url,headers,upload_ticket } = await client.request<StoriesMediaPrepareResponse>(
    'stories/media/prepare',{ placement,kind,content_type,content_length:data.length })
  const url = new URL(upload_url)
  if (url.protocol !== 'https:' && !(url.protocol === 'http:' && ['localhost','127.0.0.1','[::1]'].includes(url.hostname)))
    throw Error('Expected secure upload URL')
  const response = await fetch(url,{ method:'PUT',body:new Uint8Array(data),headers,redirect:'error',signal:AbortSignal.timeout(280000) })
  if (!response.ok) throw Error('Direct PUT failed (HTTP '+response.status+')')
  const result = await client.request<StoriesMediaCompleteResponse>('stories/media/complete',{ placement,kind,upload_ticket })
  if (result.kind !== kind || ![result.width,result.height].every(n => Number.isInteger(n) && n >= 1 && n <= 8192))
    throw Error('Invalid story media response')
  return result
}

async function upload(client:Api, placement:StoryPlacement, options:Options) {
  const id = StoryIdSchema.optional().parse(options.id)
  const video = localFile(options.video), poster = localFile(options.poster)
  const temp = mkdtempSync(join(tmpdir(),'d4u-story-'))
  try {
    const keep = options['no-compress']
    const target = keep ? video : join(temp,'story.mp4')
    if (!keep) await exec(ffmpeg,['-nostdin','-v','error','-protocol_whitelist','file','-i',video,
      '-map','0:V:0','-map','0:a:0?','-c:a','aac','-b:a','96k','-vf',
      'scale=720:1280:force_original_aspect_ratio=increase,crop=720:1280,setsar=1',
      '-c:v','libx264','-pix_fmt','yuv420p','-crf','24','-movflags','+faststart',target],{timeout:300000})
    if (statSync(target).size > 50*MiB || (keep && statSync(poster).size > 10*MiB))
      throw Error('Maximum size is 50 MiB for video and 10 MiB for poster')
    const mp4 = readFileSync(target)
    const webp = keep ? readFileSync(poster) : await sharp()(poster).rotate().resize(720,1280).webp({quality:82}).toBuffer()
    const size = await outputDimensions(mp4)
    if (mp4.toString('latin1',4,8) !== 'ftyp' || !size || size.width/size.height < 0.2 || size.width/size.height > 3 ||
        webp.length > 10*MiB || webp.toString('latin1',0,4) !== 'RIFF' || webp.toString('latin1',8,12) !== 'WEBP' ||
        !await outputDimensions(webp)) throw Error('Expected a valid MP4 and WebP story pair')
    const { stdout } = await exec(ffprobe(),['-v','error','-protocol_whitelist','file','-show_entries','format=duration',
      '-of','json',target],{timeout:30000})
    const durationSec = Number(JSON.parse(stdout).format?.duration)
    if (!Number.isFinite(durationSec) || durationSec < 0) throw Error('Invalid video duration')
    const seconds = Math.round(durationSec)
    const { width,height,url } = await put(client,placement,'video',mp4)
    const videoUrl = StoryVideoUrlSchema.parse(url)
    const posterUrl = StoryPosterUrlSchema.parse((await put(client,placement,'poster',webp)).url)
    output({ id,videoUrl,posterUrl,width,height,ratio:Number((width/height).toFixed(3)),durationSec,
      durationText:Math.floor(seconds/60)+':'+String(seconds%60).padStart(2,'0') })
  } finally { rmSync(temp,{recursive:true,force:true}) }
}

function number(value:unknown, zero = false) {
  if (typeof value !== 'string' || !/^(0|[1-9]\d*)$/.test(value) || !Number.isSafeInteger(+value) || (!zero && +value === 0))
    throw Error('Invalid story version or revision')
  return +value
}

export async function storiesCommand(key:string,args:string[],opts:Options) {
  const action = key.slice(8)
  const file = ['validate','draft','prepend'].includes(action)
  if (args.length !== Number(file)) throw Error('Unexpected arguments. Run d4u --help')
  const client = api()
  if (action === 'list') return output(await client.get('stories'))
  const placement = StoryPlacementSchema.parse(opts.placement ??
    (['validate','media upload'].includes(action) ? 'high-custom' : undefined))
  if (action === 'media upload') return upload(client,placement,opts)
  const path = 'stories/'+placement
  if (action === 'diff' || action === 'history') return output(await client.get(path+'/'+action))
  const items = file ? StoryItemsSchema.parse(readJson(args[0])) : undefined
  if (action === 'validate') return output(await client.request(path+'/validate',{items}))
  const state = await client.get<StoriesDetailResponse>(path)
  if (action === 'get') {
    if (opts.draft) return output({ placement,version:state.version,revision:state.revision,draft:state.draft })
    const { draft,...live } = state
    return output(live)
  }
  const live = opts['expected-live-version']
  const expected = {
    expected_revision:opts['expected-revision'] === undefined ? state.revision : number(opts['expected-revision'],true),
    expected_live_version:live === undefined ? state.version : live === 'none' ? null : number(live),
  }
  if (action === 'draft') return output(await client.request(path+'/draft',{...expected,items},'PUT'))
  if (action === 'revoke') return output(await client.request(path+'/draft',expected,'DELETE'))
  if (action === 'prepend') return output(await client.request(path+'/prepend',StoriesPrependRequestSchema.parse({
    ...expected,items,dry_run:!!opts['dry-run'],publish:!!opts.publish,idempotency_key:opts['idempotency-key'],
  })))
  if (action === 'rollback') return output(await client.request(path+'/rollback',{...expected,version:number(opts['release-version'])}))
  if (action === 'publish') return output(await client.request(path+'/publish',expected))
  throw Error('Unknown stories command')
}
