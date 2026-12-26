export function unifiedReference(no:unknown):no is string {
  return typeof no==='string' && no.startsWith('d4u_pi_')
}

export function unifiedPayPalReference(resource:any) {
  return [resource?.custom_id,resource?.purchase_units?.[0]?.custom_id].find(unifiedReference)
}
