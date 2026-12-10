import { accountEndpoint, accountActor } from '../../../../../lib/account-http'
import { accountAddressId, accountInput } from '../../../../../shared/contracts'

export const AUTHENTICATE = false
export const PATCH = accountEndpoint((s,r) => s.updateAddress(accountActor(r),accountAddressId(r.params.addressId),accountInput.updateAddress(r.body)))
export const DELETE = accountEndpoint((s,r) => s.deleteAddress(accountActor(r),accountAddressId(r.params.addressId)))
