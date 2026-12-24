import { outputDimensions } from '../media/encode'
import { execFile } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { promisify } from 'node:util'
import { CategoryHandleSchema, CategoryMediaSlotSchema, CategoryEntityPatchSchema, CategoryPageConfigV1,
  CdnImageUrlSchema, CdnVideoUrlSchema, defaultCategoryPage } from '../../../contracts/src/category-page'
import type { DirectImageUploadPrepareResponse } from '@d4u/contracts'
import { api, output, readJson } from '../runtime'
import { ffmpeg, MiB, quality, sharp } from '../media/spec'
import { DraftError, watchDraft } from './landing'

const edit = ['draft-id','revision','dry-run','summary']
const publish = ['confirm-publish','expected-live-version','summary','dry-run']
export const categoryFlags = {
  'category schema': [], 'category media upload':['slot','category','dry-run'],
  'category update':[...edit,'name','seo-description','active'],
  'category page init':['from','out'], 'category page get':['source','draft-id'],
  'category page validate':['category'], 'category page draft':[...edit,'watch','file'],
  'category page diff':['draft-id'], 'category page revoke':['category','draft-id'],
  'category page publish':[...publish,'draft-id','revision'], 'category page history':['limit'],
  'category page rollback':[...publish,'restore-entity','release-version'],
  'category page reset':publish, 'category page revalidate':[],
}
type Options = Record<string,string|boolean|undefined>
function required(value: unknown, name: string) {
  if (typeof value !== 'string' || !value.trim()) throw new Error('Provide --'+name)
  return value
}
function number(value: unknown, name: string) {
  const n = required(value,name)
  if (!/^[1-9]\d*$/.test(n) || !Number.isSafeInteger(+n)) throw new Error('Invalid --'+name)
  return +n
}
function draftId(value: unknown) {
  const id = required(value,'draft-id')
  if (!/^cpd_[\w-]{1,80}$/.test(id)) throw new Error('Invalid draft ID')
  return id
}
function readConfig(file: string) {
  try { return CategoryPageConfigV1.parse(readJson(file)) }
  catch (error) { throw new DraftError('VALIDATION_FAILED',String(error),'请对照 d4u category schema --json 检查配置') }
}

async function upload(file: string, options: Options) {
  const category = CategoryHandleSchema.parse(options.category)
  const slot = CategoryMediaSlotSchema.parse(options.slot)
  const video = slot.includes('video')
  const kind = video ? 'video' : 'image'
  const width = slot.endsWith('mobile') ? 1200 : 2000
  const input = resolve(file)
  if (!statSync(input).isFile()) throw new Error('Provide a local file')
  let data: Buffer
  if (video) {
    const temp = mkdtempSync(join(tmpdir(),'d4u-category-'))
    try {
      const target = join(temp,'banner.mp4')
      for (const crf of [24,30]) {
        await promisify(execFile)(ffmpeg,['-nostdin','-y','-v','error','-protocol_whitelist','file','-i',input,
          '-map','0:V:0','-an','-vf',`scale='trunc(min(iw,${width})/2)*2':-2`,'-c:v','libx264','-pix_fmt','yuv420p',
          '-crf',String(crf),'-movflags','+faststart',target],{ timeout:180000 })
        if (statSync(target).size <= 25*MiB) break
      }
      if (statSync(target).size > 50*MiB) throw new Error('Video exceeds 50 MiB')
      data = readFileSync(target)
    } finally { rmSync(temp,{recursive:true,force:true}) }
  } else {
    data = await sharp()(input).rotate().resize({width,withoutEnlargement:true}).webp({quality}).toBuffer()
    if (data.length > 10*MiB) throw new Error('Image exceeds 10 MiB')
  }
  const binding = { category,slot,kind,...await outputDimensions(data) }
  const request = { ...binding,filename:slot+(video ? '.mp4' : '.webp'),
    content_type:video ? 'video/mp4' : 'image/webp',content_length:data.length }
  if (options['dry-run']) return output({dry_run:true,...request})
  const client = api()
  const { upload_url,headers,upload_ticket } = await client.request<DirectImageUploadPrepareResponse>('categories/media/prepare',request)
  const url = new URL(upload_url)
  if (url.protocol !== 'https:' && !(url.protocol === 'http:' && ['localhost','127.0.0.1','[::1]'].includes(url.hostname)))
    throw new Error('Expected a secure upload URL')
  const response = await fetch(url,{method:'PUT',body:new Uint8Array(data),headers,redirect:'error',signal:AbortSignal.timeout(280000)})
  if (!response.ok) throw new Error('Direct PUT failed (HTTP '+response.status+')')
  const result = await client.request<{url:string}>('categories/media/complete',{...binding,upload_ticket})
  const schema = video ? CdnVideoUrlSchema : CdnImageUrlSchema
  schema.parse(result.url)
  output(result)
}

async function save(path: string, options: Options, update: boolean) {
  const version = {
    draft_id:options['draft-id'] === undefined ? undefined : draftId(options['draft-id']),
    revision:options.revision === undefined ? undefined : number(options.revision,'revision'),
  }
  if (version.draft_id && !version.revision) throw new Error('Provide --revision for an existing draft')
  if (options.watch && options['dry-run']) throw new Error('Choose --watch or --dry-run')
  const file = update ? '' : required(options.file,'file')
  const active = options.active
  if (active !== undefined && active !== 'true' && active !== 'false') throw new Error('Use --active true|false')
  const entity_patch = update ? CategoryEntityPatchSchema.parse({
    name:options.name, description:options['seo-description'],is_active:active === undefined ? undefined : active === 'true',
  }) : undefined
  if (update && !Object.values(entity_patch!).some(v => v !== undefined)) throw new Error('Provide a category change')
  async function send() {
    const config = update ? undefined : readConfig(file)
    const body = { ...version,config,entity_patch,summary:options.summary }
    if (options['dry-run']) return output({dry_run:true,...body})
    const result = await api().request<{draft_id:string;revision:number}>(path+'draft',body)
    if (!Number.isSafeInteger(result.revision) || result.revision<1 || (version.draft_id && version.draft_id !== result.draft_id))
      throw new Error('Invalid draft response')
    version.draft_id = draftId(result.draft_id)
    version.revision = result.revision
    if (options.watch) console.log(JSON.stringify({event:'saved',...result}))
    else output(result)
  }
  return options.watch ? watchDraft(file,send,version) : send()
}

export async function categoryCommand(key: string, args: string[], options: Options) {
  if (args.length !== (key === 'category schema' ? 0 : 1)) throw new Error('Invalid arguments for '+key)
  const [arg] = args
  if (key === 'category schema') return output(await api().request('categories/schema'))
  if (key === 'category media upload') return upload(arg,options)
  const action = key.split(' ').at(-1)!
  if (action === 'revoke') {
    const id = draftId(options['draft-id'] ?? arg)
    const handle = options['draft-id'] ? arg : options.category
    const category = handle === undefined ? '_draft' : CategoryHandleSchema.parse(handle)
    return output(await api().request('categories/'+category+'/draft/'+id+'/revoke',{}))
  }
  const handle = CategoryHandleSchema.parse(action === 'validate' ? options.category : arg)
  const path = 'categories/'+handle+'/'
  switch (action) {
    case 'init': {
      const source = options.from ?? 'live'
      const out = required(options.out,'out')
      if (typeof source !== 'string' || !/^(live|default|version:[1-9]\d*)$/.test(source)) throw new Error('Invalid --from')
      const config = source === 'default' ? defaultCategoryPage() :
        (await api().request<{config:unknown}>(path+'page'+(source === 'live' ? '' : '?source=version&version='+source.slice(8)))).config
      writeFileSync(out,JSON.stringify(CategoryPageConfigV1.parse(config ?? defaultCategoryPage()),null,2)+'\n',{flag:'wx',mode:0o600})
      return output({handle,source,file:out})
    }
    case 'get': {
      const source = options.source ?? (options['draft-id'] ? 'draft' : 'live')
      if (source !== 'live' && source !== 'draft') throw new Error('Invalid --source')
      if (source === 'live' && options['draft-id']) throw new Error('Choose --source draft')
      return output(await api().request(path+'page?source='+source+(source === 'draft' ? '&draft_id='+draftId(options['draft-id']) : '')))
    }
    case 'validate': return output(await api().request(path+'validate',{config:readConfig(arg)}))
    case 'draft': case 'update': return save(path,options,action === 'update')
    case 'diff': return output(await api().request(path+'diff?draft_id='+draftId(options['draft-id'])))
    case 'history': return output(await api().request(path+'history'+(options.limit ? '?limit='+number(options.limit,'limit') : '')))
    case 'revalidate': return output(await api().request(path+'revalidate',{}))
  }
  if (!['publish','rollback','reset'].includes(action)) throw new Error('Unknown action')
  if (Boolean(options['dry-run']) === Boolean(options['confirm-publish']))
    throw new Error('Choose --dry-run or --confirm-publish after operator approval')
  const expected = options['expected-live-version']
  const expected_live_version = expected === 'none' ? null :
    expected !== undefined || action === 'publish' ? number(expected,'expected-live-version') : undefined
  const body = {
    confirm_publish:options['confirm-publish'],dry_run:options['dry-run'],expected_live_version,summary:options.summary,
    ...(action === 'publish' && { draft_id:draftId(options['draft-id']),revision:number(options.revision,'revision') }),
    ...(action === 'rollback' && { version:number(options['release-version'],'version'),restore_entity:options['restore-entity'] }),
  }
  output(await api().request(path+action,body))
}
