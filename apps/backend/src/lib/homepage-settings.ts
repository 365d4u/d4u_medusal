import { bad, validateWebsiteContent } from './store-management'

type Document = Record<string, unknown>
type HomepageSettings = Document & { crisp_enabled?: boolean }
type HomepageUpdate = { envelope: Document | null, fields: HomepageSettings }

function isDocument(value: unknown): value is Document {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

// Imported settings use { status, msg, data }. Older flat records must stay
// readable without a new data object hiding their announcements and videos.
function parts(value: Document) {
  if (!isDocument(value.data)) return { envelope: null, fields: value }
  const { data, crisp_enabled, ...envelope } = value
  return { envelope, fields: data }
}

export function readHomepageSettings(value: unknown) {
  const current = isDocument(value) && Object.keys(value).length ? value : { data: {} }
  const { envelope, fields } = parts(current)
  const settings = { ...fields, crisp_enabled: fields.crisp_enabled === true }
  return envelope ? { ...envelope, data: settings } : settings
}

export function validateHomepageUpdate(value: unknown): HomepageUpdate {
  if (!isDocument(value) || (Object.hasOwn(value, 'data') && !isDocument(value.data))) {
    throw bad('Invalid homepage settings.')
  }
  const { envelope, fields } = parts(value)
  const rootFlag = envelope && Object.hasOwn(value, 'crisp_enabled')
  if (rootFlag && Object.hasOwn(fields, 'crisp_enabled')) throw bad('Specify crisp_enabled only once.')
  const source = rootFlag ? value : fields
  if (Object.hasOwn(source, 'crisp_enabled')) {
    if (typeof source.crisp_enabled !== 'boolean') throw bad('crisp_enabled must be a boolean.')
    return { envelope, fields: { ...fields, crisp_enabled: source.crisp_enabled } }
  }
  return { envelope, fields }
}

export function mergeHomepageSettings(stored: unknown, update: HomepageUpdate) {
  const current = parts(readHomepageSettings(stored))
  const value = current.envelope
    ? { ...current.envelope, ...update.envelope, data: { ...current.fields, ...update.fields } }
    : { ...current.fields, ...update.envelope, ...update.fields }
  return validateWebsiteContent(value)
}
