import { maxHighCustomPins, pinScope, type PinsDetailResponse, type PinsMutationResponse } from '../../../contracts/src/high-custom-pins'
import { api, output, readJson } from '../runtime'

const locks = ['category','expected-revision','expected-live-version']
const write = [...locks,'publish']
export const pinsFlags = {
  'pins list':[], 'pins get':['category','draft'], 'pins validate':['category'],
  'pins set':write, 'pins prepend':[...write,'dry-run','idempotency-key'],
  'pins remove':[...write,'id'], 'pins clear':write, 'pins diff':['category'],
  'pins publish':locks, 'pins revoke':locks, 'pins history':['category'], 'pins rollback':[...locks,'release-version'],
}

function number(value:unknown,zero=false) {
  if (typeof value !== 'string' || !/^(0|[1-9]\d*)$/.test(value) || !Number.isSafeInteger(+value) || (!zero && !+value))
    throw Error('Invalid version or revision')
  return +value
}

export async function pinsCommand(action:string,args:string[],opts:Record<string,string|boolean|undefined>) {
  const file = ['validate','set','prepend'].includes(action)
  if (args.length !== Number(file)) throw Error('Unexpected arguments. Run d4u --help')
  const scope = pinScope(opts.category)
  if (!scope) throw Error('Invalid category')
  const client = api()
  const root = 'high-custom-pins'
  if (action === 'list') return output(await client.get(root))
  const path = root+'/'+scope
  if (action === 'diff' || action === 'history') return output(await client.get(path+'/'+action))
  const raw = file ? readJson(args[0]) : []
  let items = Array.isArray(raw) ? raw : raw?.items
  if (!Array.isArray(items) || items.length > maxHighCustomPins) throw Error('Expected up to 60 pins')
  if (action === 'validate') return output(await client.request(path+'/validate',{items}))
  const state = await client.get<PinsDetailResponse>(path)
  const {draft,...live} = state
  if (action === 'get') return output(opts.draft ? {scope,revision:state.revision,version:state.version,draft} : live)
  const version = opts['expected-live-version']
  const expected = {
    expected_revision:opts['expected-revision'] === undefined ? state.revision : number(opts['expected-revision'],true),
    expected_live_version:version === undefined ? state.version : version === 'none' ? null : number(version),
  }
  if (action === 'prepend') return output(await client.request(path+'/prepend',{
    ...expected,items,publish:!!opts.publish,dry_run:!!opts['dry-run'],idempotency_key:opts['idempotency-key'],
  }))
  if (action === 'rollback') return output(await client.request(path+'/rollback',{...expected,version:number(opts['release-version'])}))
  if (action === 'revoke') return output(await client.request(path+'/draft',expected,'DELETE'))
  if (action === 'publish') return output(await client.request(path+'/publish',expected))
  if (action === 'clear' && opts.publish) return output(await client.request(path+'/reset',expected))
  if (action === 'remove') {
    const base = draft?.items ?? state.items
    const id = opts.id
    items = base.filter(p=>p.pin_id !== id && (p.kind !== 'product' || (p.product_id !== id && p.product_handle !== id)))
    if (!id || items.length !== base.length-1) throw Error('Expected exactly one matching pin')
  }
  const saved = await client.request<PinsMutationResponse>(path+'/draft',{...expected,items},'PUT')
  if (!opts.publish) return output(saved)
  return output(await client.request(path+'/publish',{
    expected_revision:saved.revision,expected_live_version:saved.version,
  }))
}
