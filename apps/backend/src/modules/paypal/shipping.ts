const clean = (value: unknown, limit: number) =>
  Array.from(String(value ?? '').replace(/[\x00-\x1f\x7f\s]+/g,' ').trim()).slice(0,limit).join('')

export function paypalShipping(value: unknown) {
  const s = value as Record<string,unknown> | undefined
  const country = clean(s?.country_code,3).toUpperCase()
  const line = clean(s?.address_1,300)
  const name = clean([s?.first_name,s?.last_name].filter(Boolean).join(' '),300)
  if (!s || !line || !name || !/^[A-Z]{2}$/.test(country))
    return {shipping_preference:'NO_SHIPPING',unit:{}}
  const optional = {
    address_line_2:clean(s.address_2,300),admin_area_1:clean(s.province,300),
    admin_area_2:clean(s.city,120),postal_code:clean(s.postal_code,60),
  }
  return {shipping_preference:'SET_PROVIDED_ADDRESS',unit:{shipping:{
    name:{full_name:name},address:{address_line_1:line,country_code:country,
      ...Object.fromEntries(Object.entries(optional).filter(([,v])=>v))},
  }}}
}
