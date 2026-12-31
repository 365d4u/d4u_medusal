// Worker readers receive PostgreSQL scalars and JSON only. No Medusa instances
// can cross that boundary. Keep the existing instanceof check and reject construction.
export class BigNumber {
  constructor() { throw new Error('Unexpected BigNumber construction in worker') }
}

export class MedusaError extends Error {
  static readonly Types = { INVALID_DATA: 'invalid_data', NOT_FOUND: 'not_found' }
  constructor(readonly type: string, message: string) { super(message) }
}
