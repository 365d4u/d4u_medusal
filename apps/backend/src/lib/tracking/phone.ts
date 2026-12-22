// National significant lengths only. A trunk zero is removable only in the
// countries marked here. Keep ambiguous digits unchanged rather than guessing.
const plans: Record<string, [prefix:string, nationalLength:number, trunk?:boolean]> = {
  us:['1',10], ca:['1',10], gb:['44',10,true], uk:['44',10,true], au:['61',9,true],
  fr:['33',9,true], es:['34',9], nl:['31',9,true], in:['91',10,true], cn:['86',11],
  jp:['81',10,true], hk:['852',8], sg:['65',8], mx:['52',10],
}

export function metaPhone(raw?: string, country?: string) {
  const value = raw?.trim()
  if (!value || !/^\+?[\d\s().-]+$/.test(value)) return
  const digits = value.replace(/\D/g,'')
  if (value.startsWith('+') || digits.startsWith('00')) {
    const international = value.startsWith('+') ? digits : digits.slice(2)
    return /^[1-9]\d{7,14}$/.test(international) ? international : undefined
  }
  if (digits.length<8 || digits.length>15) return
  const plan = plans[country?.trim().toLowerCase() ?? '']
  if (Array.isArray(plan)) {
    const [prefix,length,trunk] = plan
    const national = trunk ? digits.replace(/^0/,'') : digits
    if (national.length===length && !national.startsWith('0')) return prefix+national
  }
  return digits
}
