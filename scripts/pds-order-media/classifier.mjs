import { extname } from 'node:path'

export const stages = ['sketch', 'cad', 'wax', 'casting', 'finished']
const internal = /分色图|石资料|3D打印文件|打印文件|石重表|内部|工艺单|报价|成本|核算|核价|工费|料费|进价|底价/i
const labEstimate = /实验室[^\n/\\]*(?:钻石|石重|成本)?预估/
const weightCad = /排石确认|3D|cad/i
const archive = /^(?:\d+|旧|backup|备份)$/i
const wax = /蜡模|出蜡/
const casting = /倒模|银模|执模/
const finished = /成品|出货|发货/
const cad = /大型排石|排石确认|大型完成|3D确认|3D图/i

const explicitDraft = /-?改(?:\d+|[一二三四五六七八九十]+)|第?(?:\d+|[一二三四五六七八九十]+)稿|(?<![a-z])v\d+|终稿/gi
const numberedDraft = new RegExp('(?:初稿|修改稿|改稿|' + explicitDraft.source + ')_0[1-4]\\.jpg$', 'i')
const productView = /(?:戒指|耳钉|耳环|链子模板|手链|项链|吊坠|牙套|手镯|手表).*_0[1-9]\.(?:jpe?g|webp)$/i

// Keep only the label, never the original filename. _01..04 are views of the same draft.
function versionHint(name) {
  const labels = name.match(explicitDraft)
  if (labels) return labels.length === 1 ? labels[0] : 'ambiguous'
  const stem = name.replace(/\.[a-z0-9]+$/i, '')
  if (/(?:^|[_\sg])改$/i.test(stem)) return '改'
  return stem.match(/修改稿|改稿|-改$/)?.[0] ?? null
}

export function orderNumber(name) {
  return name.match(/^((?:CD\d{2,4}[A-Z]{3}\d+)|(?:(?:TE|YP|GF)\d+))/i)?.[1].toUpperCase() ?? null
}

export function mediaType(name) {
  const ext = extname(name).toLowerCase()
  if (/^\.(?:jpe?g|png|webp|bmp|tiff?|gif|heic|heif|avif)$/.test(ext)) return 'image'
  if (/^\.(?:mp4|mov|m4v|avi|mkv|webm|wmv|3gp|mts|m2ts|flv)$/.test(ext)) return 'video'
  return null
}

export function skipFinishedFolder(name) {
  const normalized = name.normalize('NFKC').trim()
  return archive.test(normalized) || internal.test(normalized) || labEstimate.test(normalized)
}

export function classify(order, relativePath, protectedSet) {
  const dirs = relativePath.normalize('NFKC').split(/[\\/]/)
  const name = dirs.pop()
  const parts = [...dirs, name]
  const weightEstimate = parts.some(part => part.includes('预估重量'))
  const confirmedCad = weightEstimate && parts.some(part => weightCad.test(part))
  const blocked = parts.some(part => internal.test(part) || labEstimate.test(part)) ||
    (weightEstimate && !confirmedCad)
  // Scanners normally pass an order-relative path. Also accept a full path.
  const boundary = dirs.findIndex(d=>orderNumber(d)===order.toUpperCase())
  if (boundary>=0) dirs.splice(0,boundary+1)
  const folderHint = [...dirs].reverse().map(d=>versionHint(d.trim())).find(Boolean)
  const type = mediaType(name)
  const result = (decision, reason, stage = null) => ({
    decision, reason, stage, version_hint: versionHint(name) ?? folderHint ?? null,
  })
  if (blocked) return result('blocked', 'internal_factory_file')
  if (!type) return result('blocked', 'non_media_extension')
  if (dirs.some(d => archive.test(d.trim()))) return result('archived_subdir', 'archive')

  const include = stage => isProtected(protectedSet, order, stage)
    ? result('protected_admin_stage', 'website_admin', stage) : result('include', stage, stage)
  const context = [...dirs, name]
  if (context.some(part => finished.test(part))) return include('finished')
  if (context.some(part => casting.test(part))) return include('casting')
  if (wax.test(name) || wax.test(dirs.at(-1))) return include('wax')
  if (type === 'image') {
    if (cad.test(name) || confirmedCad) return include('cad')
    if (!/3d/i.test(name) && (folderHint || numberedDraft.test(name) || (dirs.length === 0 && productView.test(name)))) {
      return include('sketch')
    }
    if (/首稿/.test(name) || (order && orderNumber(name) === order.toUpperCase() && !/3d/i.test(name))
      || /^\d+(?:\.\d+)?mm[-_ ].+_\d+\./i.test(name)) return include('sketch')
  }
  return result('needs_review', 'unrecognized')
}

// Keep only allowlisted diagnostic tokens. Order remarks and free text may contain PII.
export function safeName(input) {
  const name = input.normalize('NFKC')
  const ext = extname(name).toLowerCase()
  const suffix = mediaType(name) || /^\.(dxf|stl|3dm|obj|xlsx?|pdf|psd|ai|zip|rar|txt|docx?)$/.test(ext) ? ext : '.other'
  const token = [internal, wax, casting, finished, cad, /首稿/].map(re => name.match(re)?.[0]).find(Boolean)
  const pattern = /^IMG_/i.test(name) ? 'IMG_xxxx' : /^(?:\d{8}_\d{6}|YYYYMMDD_hhmmss)/.test(name) ? 'YYYYMMDD_hhmmss' : 'other'
  return (token ?? pattern) + suffix
}

export function protectedStages(input) {
  const rows = Array.isArray(input) ? input : input?.protected
  if (!Array.isArray(rows)) throw new Error('Invalid protected stages')
  return new Set(rows.map(row => {
    const order = row.order_no.trim()
    const stage = row.stage.trim().toLowerCase()
    if (!/^[A-Za-z0-9#_-]{2,64}$/.test(order) || !stages.includes(stage)) throw new Error('Invalid protected stage')
    return order.toUpperCase() + ':' + stage
  }))
}

export function isProtected(set, order, stage) {
  return !!stage && !!set?.has(order.trim().toUpperCase() + ':' + stage.trim().toLowerCase())
}
