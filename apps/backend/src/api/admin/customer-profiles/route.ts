import { customerProfiles } from '../../../lib/customer-profiles'

// The global admin middleware requires the verified human IAM session.
export const AUTHENTICATE = false
export const GET = customerProfiles('list')
export const POST = customerProfiles('create')
