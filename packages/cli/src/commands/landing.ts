import { readFileSync, watch } from 'node:fs'
import { basename, dirname } from 'node:path'
import { visit } from 'jsonc-parser/lib/esm/main.js'
import {
  LANDING_REFERENCE, LANDING_SORTS, validateLandingDraftStructure,
  type CatalogGetResponse, type CatalogListResponse, type LandingDraftMetadata, type LandingGetResponse,
  type LandingPageDraftInput, type LandingPreviewRequest, type LandingPreviewResponse,
  type LandingSchemaResponse, type LandingValidationResult, type StorefrontConfigResponse,
} from '../../../contracts/src/landing'
import { api, ApiError, output } from '../runtime'
import { UpgradeRequired } from '../version'

const filters = ['ids','handles','q','category-id','category-handle','tag-ids','collection-id','new-arrivals','sort','limit','offset']
export const landingFlags = {
  'storefront config': [], 'catalog list': filters, 'catalog get': [],
  'landing schema': [], 'landing validate': [], 'landing preview': ['watch','draft-id','revision'],
  'landing get': [], 'landing status': [], 'landing refresh': [], 'landing revoke': [],
}
interface Options {
  watch?: boolean
  'draft-id'?: string
  revision?: string
  [key: string]: string | boolean | undefined
}

export class DraftError extends Error {
  constructor(readonly code: string, message: string, readonly suggestion: string,
    readonly result?: LandingValidationResult) { super(message) }
}

const remedies: Record<number, [string,string]> = {
  401: ['UNAUTHORIZED','请运行 d4u login 登录 365D IAM'],
  403: ['FORBIDDEN','停止操作，按需申请 store-settings、catalog-read、landing-edit 或 landing-preview 权限'],
  404: ['NOT_FOUND','请核对商品 handle 或草稿 ID，并确认当前站点'],
  409: ['REVISION_CONFLICT','已停止更新，请先运行 d4u landing get <id> --json 核对差异和当前版本'],
  410: ['GONE','预览已撤销或过期，已停止更新，请确认后另建预览'],
  503: ['LANDING_UNAVAILABLE','数据源暂不可用，请稍后再试'],
}

export function landingError(error: unknown) {
  if (error instanceof UpgradeRequired) return { ...error.details, suggestion: '请运行 d4u upgrade' }
  if (error instanceof DraftError)
    return { ...error.result, code: error.code, message: error.message, suggestion: error.suggestion }
  if (error instanceof ApiError) {
    const { status, details, message } = error
    const [fallback, hint] = remedies[status] ?? [details.errors ? 'VALIDATION_FAILED' : 'API_ERROR','请检查参数及字段错误后重试']
    const code = status === 401 || status === 403 || typeof details.code !== 'string' ? fallback : details.code
    const original = details.code && details.code !== code ? { api_code: details.code } : {}
    const reason = status === 404 ? '未找到商品或草稿' : status === 410 ? '草稿已撤销或过期' : code
    return { ...details, ...original, status, code, message: message.replace('Invalid API response', reason),
      suggestion: typeof details.suggestion === 'string' && details.suggestion ? details.suggestion : hint }
  }
  const network = error instanceof TypeError || (error instanceof Error && error.name === 'TimeoutError')
  return { code: network ? 'NETWORK_ERROR' : 'INVALID_ARGUMENT', message: error instanceof Error ? error.message : String(error),
    suggestion: network ? '请检查网络及 d4u config show，重试前核对远端草稿版本' : '请运行 d4u --help 核对参数' }
}

function numberOption(value: string, name: string, min: number, max = Number.MAX_SAFE_INTEGER) {
  const n = Number(value)
  if (!/^\d+$/.test(value) || !Number.isSafeInteger(n) || n < min || n > max)
    throw new Error('Invalid --' + name + ': expected integer ' + min + '..' + max)
  return n
}

function identifier(value: string) {
  if (!LANDING_REFERENCE.test(value)) throw new Error('Invalid identifier: ' + value)
  return value
}

function catalogPath(options: Options) {
  if (options.ids !== undefined && options.handles !== undefined) throw new Error('Choose --ids or --handles')
  const query = new URLSearchParams()
  for (const key of filters) {
    const option = options[key]
    if (option === undefined) continue
    const value = String(option)
    if (key === 'limit') numberOption(value, key, 1, 100)
    if (key === 'offset') numberOption(value, key, 0)
    if (key === 'sort' && !LANDING_SORTS.some(sort => sort === value)) throw new Error('Invalid --sort')
    query.set(key.replaceAll('-', '_'), value)
  }
  return 'catalog/list' + (query.size ? '?' + query : '')
}

function checkValidation(result: LandingValidationResult) {
  if (!result.valid || result.errors.length)
    throw new DraftError('VALIDATION_FAILED','配置校验失败','请按 errors 中的路径和建议修复配置',result)
}

function readDraft(file: string) {
  let source: string
  try { source = readFileSync(file, 'utf8') }
  catch (error) { throw new DraftError('FILE_ERROR',String(error),'请检查文件路径及读取权限') }
  let draft: unknown
  try { draft = JSON.parse(source) }
  catch (error) {
    // V8 omits offsets for some unexpected tokens. Diagnose only after strict JSON.parse fails.
    let position: number | undefined
    visit(source, { onError: (_, offset) => { position ??= offset } }, { disallowComments: true })
    const lines = source.slice(0, position ?? source.length).split(/\r\n?|\n/)
    throw new DraftError('INVALID_JSON',file + ' 第 ' + lines.length + ' 行第 ' + (lines.at(-1)!.length + 1) +
      ' 列 ' + String(error),'请检查双引号、逗号与括号，保存合法 JSON')
  }
  checkValidation(validateLandingDraftStructure(draft))
  return draft as LandingPageDraftInput
}

async function preview(file: string, options: Options) {
  const client = api()
  const version: Pick<LandingPreviewRequest, 'draft_id' | 'revision'> = {}
  if (options['draft-id'] !== undefined) version.draft_id = identifier(options['draft-id'])
  if (options.revision !== undefined) version.revision = numberOption(options.revision, 'revision', 1)

  async function save() {
    const draft = readDraft(file)
    const response = await client.request<LandingPreviewResponse>('landing/preview', { draft, ...version })
    if (!response.draft_id || !Number.isSafeInteger(response.revision) || response.revision < 1 ||
        (version.draft_id && response.draft_id !== version.draft_id))
      throw new ApiError(502, '预览响应缺少有效版本或草稿 ID 不匹配', {
        code: 'INVALID_PREVIEW_RESPONSE', suggestion: '已停止更新，请先核对远端草稿与版本',
      })
    version.draft_id = response.draft_id
    version.revision = response.revision
    if (options.watch) console.log(JSON.stringify({ event: 'saved', ...response }))
    else output(response)
  }
  if (!options.watch) return save()

  return watchDraft(file,save,version)
}

export async function watchDraft(file: string, save: () => Promise<void>, version: { draft_id?: string;revision?: number }) {
  // Watch the directory so atomic editor renames do not detach the listener.
  // Only one save may be in flight, including the initial creation.
  await new Promise<void>((_, reject) => {
    let timer: NodeJS.Timeout | undefined
    let busy = false
    let pending = false
    const watcher = watch(dirname(file), (_, name) => {
      if (name && name !== basename(file)) return
      clearTimeout(timer)
      pending = false
      timer = setTimeout(() => void update(), 250)
    })
    function stop(error: unknown) {
      clearTimeout(timer)
      watcher.close()
      reject(error)
    }
    watcher.on('error', stop)
    async function update() {
      if (busy) { pending = true; return }
      busy = true
      try { await save() }
      catch (error) {
        if (!(error instanceof DraftError || (error instanceof ApiError && error.status === 400 && error.details.errors)))
          return stop(error)
        const details = landingError(error)
        const message = version.revision
          ? '配置有误，已保留上个有效版本（revision ' + version.revision + '），未更新'
          : '配置有误，未更新'
        console.log(JSON.stringify({ event: 'error', ...version, ...details, message: message + '。' + details.message }))
      }
      busy = false
      if (pending) { pending = false; void update() }
    }
    void update()
  })
}

export async function landingCommand(key: string, args: string[], options: Options) {
  const noArg = ['storefront config','catalog list','landing schema'].includes(key)
  if (args.length !== (noArg ? 0 : 1)) throw new Error('Invalid arguments for ' + key)
  const [arg] = args
  switch (key) {
    case 'storefront config': return output(await api().request<StorefrontConfigResponse>('storefront/config'))
    case 'catalog list': return output(await api().request<CatalogListResponse>(catalogPath(options)))
    case 'catalog get': return output(await api().request<CatalogGetResponse>('catalog/products/' + encodeURIComponent(identifier(arg))))
    case 'landing schema': return output(await api().request<LandingSchemaResponse>('landing/schema'))
    case 'landing validate': {
      const draft = readDraft(arg)
      const result = await api().request<LandingValidationResult>('landing/validate', draft)
      checkValidation(result)
      return output(result)
    }
    case 'landing preview': return preview(arg, options)
  }
  const path = 'landing/' + encodeURIComponent(identifier(arg))
  if (key === 'landing get') return output(await api().request<LandingGetResponse>(path))
  const action = key.split(' ')[1]
  output(await api().request<LandingDraftMetadata>(path + '/' + action, action === 'status' ? undefined : {}))
}
