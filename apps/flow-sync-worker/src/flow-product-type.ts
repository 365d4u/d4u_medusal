// AUTO-GENERATED from packages/contracts/src/flow-product-type.ts — DO NOT EDIT DIRECTLY
// Pure projection shared with the independently deployed Flow worker.
export const flowProductTypes = ['G0','G1','G2','G3','GX'] as const
export type FlowProductType = typeof flowProductTypes[number]

const modes = {
  G0:'standard', G1:'standard', G2:'bespoke', G3:'bespoke', GX:'bespoke',
} as const satisfies Record<FlowProductType,'standard'|'bespoke'>

export function flowProductType(value?:string|null) {
  const product_type=value?.trim().toUpperCase()
  if (!product_type) return null
  if (!Object.hasOwn(modes,product_type)) return 'unknown'
  const code=product_type as FlowProductType
  return {product_type:code,fulfillment_mode:modes[code]}
}

export const repairReasons = [
  'same','bespoke_to_standard','standard_to_bespoke','metadata_only','lines_only',
  'skipped_duplicate','skipped_missing','skipped_non_flow','skipped_test','skipped_native_conflict',
  'skipped_pending','skipped_invalid_snapshot',
] as const
export type RepairReason = typeof repairReasons[number]
export type RepairReport = {counts:Record<RepairReason,number>, samples:{reason:RepairReason, index:number}[]}
