// Request-local only. Never retain credentials, payloads, provider text or redirect URLs.
export type StartTrace = {
  stage:'start'|'configuration'|'prepare'|'paypal_oauth'|'paypal_create'|'paypal_verify'|'sendTrade'|'response'|'action'|'persist'
  environment?:'sandbox'|'production'
  httpStatus?:number
  reason?:'invalid_xml'|'invalid_signature'|'binding_mismatch'|'invalid_destination'|'invalid_response'|'http_error'|'rejected'
  upstreamCode?:string
  hasPaymentId?:boolean
}

export class StartRejected extends Error {
  constructor() { super('Payment initialization rejected') }
}
