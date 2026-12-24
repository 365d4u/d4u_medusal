import { accountEmail } from '../../shared/contracts/account'

// Apply the same normalization as login, including for imported addresses.
export function emailLocalPart(email:string) {
  return accountEmail(email).split('@',1)[0].slice(0,100)
}

export function googleName(claims:{name?:unknown,given_name?:unknown,family_name?:unknown}) {
  const clean = (value:unknown) => typeof value==='string' ? value.replace(/[\p{Cc}\p{Cf}]/gu,'').trim() : ''
  const name = clean(claims.name) || [clean(claims.given_name),clean(claims.family_name)].filter(Boolean).join(' ')
  return name ? [...name].slice(0,100).join('') : undefined
}
