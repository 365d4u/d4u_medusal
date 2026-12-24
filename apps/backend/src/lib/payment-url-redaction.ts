// Used on raw request URLs, referrers and URLs embedded in event text.
export function redactPaymentUrlSecrets(text: string): string {
  text = text.replace(/pt_[A-Za-z0-9_-]{43}/g, '[REDACTED]')
  return text.replace(/(\/(?:pay|custom-payment-cards|store\/(?:custom-orders\/)?payment-cards)\/)[^/?#\s]+/gi, '$1[REDACTED]')
    .replace(/(\/store\/invoices\/by-token\/)[^/?#\s]+/gi, '$1[REDACTED]')
    .replace(/(\/payit\/\d+\/)[^/?#\s]+/gi, '$1[REDACTED]')
    .replace(/(\/(?:checkout|custom-payment)\/(?:callback|return)\/?\?)([^#\s]*)/gi, (_match, prefix, query: string) =>
      prefix + query.replace(/(^|&)([^=&]+)=[^&]*/g, '$1$2=[REDACTED]'))
    .replace(/([?&])([^=?&#\s]+)=([^&#\s]*)/g, (whole, separator, key) => {
      let name: string
      try { name = decodeURIComponent(key).toLowerCase() } catch { return whole }
      return ['ref','rt','return_ref','provider_token','token','payerid','payer_id','access_token','card_token'].includes(name)
        ? separator + key + '=[REDACTED]' : whole
    })
}
