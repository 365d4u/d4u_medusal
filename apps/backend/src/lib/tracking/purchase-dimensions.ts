// Only normalized provider names and promotion codes cross the MP boundary.
const methods = new Map<string,string>([
  ['card','card'],['credit card','card'],['credit_card','card'],['ocean_card','card'],
  ['paypal','paypal'],['pp_paypal_paypal','paypal'],['paypal_ppcp','paypal'],['paypal_pay_in_4','paypal'],
  ['applepay','apple_pay'],['apple_pay','apple_pay'],['ocean_applepay','apple_pay'],
  ['pp_oceanpayment-applepay_oceanpayment','apple_pay'],
  ['googlepay','google_pay'],['google_pay','google_pay'],['google pay','google_pay'],
  ['klarna','klarna'],['pp_oceanpayment-klarna_oceanpayment','klarna'],
  ['afterpay','afterpay'],['pp_oceanpayment-afterpay_oceanpayment','afterpay'],
  ['oceanpayment','oceanpayment'],['pp_oceanpayment_oceanpayment','oceanpayment'],
])

export function paymentMethod(...values: unknown[]) {
  for (const raw of values) {
    const method = typeof raw==='string' && methods.get(raw.trim().toLowerCase())
    if (method) return method
  }
}

export function promotionCode(value: unknown) {
  if (typeof value==='string' && /^[a-z0-9][\w.-]{0,99}$/i.test(value) &&
      !/\d{7}|token|secret|password|bearer/i.test(value)) return value
}

export function amountParam(value: unknown) {
  if (typeof value==='string' && /^\d+$/.test(value) && Number.isSafeInteger(Number(value))) return Number(value)/100
}
