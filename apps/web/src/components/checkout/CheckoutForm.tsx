import Image from 'next/image'
import Link from 'next/link'
import { Award, ChevronDown, Package, ShieldCheck } from 'lucide-react'
import { useState, type InputHTMLAttributes } from 'react'
import type { StorefrontCartAddress } from '@/lib/cart-api'
import { checkoutUI } from './CheckoutLayout'
import { states } from '@/lib/us-states'

export function CheckoutPerks() {
  return (
    <div className="flex items-center justify-between gap-1">
      {([[Package, 'Free', 'shipping'], [ShieldCheck, '14-day', 'returns'], [Award, '1.5-year', 'warranty']] as const).map(([Icon, title, line]) => (
        <div key={String(title)} className="flex items-center gap-1 rounded-md bg-[#f6f6f6] py-2 px-1.5 sm:px-2 xl:px-3 min-w-0">
          <Icon strokeWidth={1.6} className="size-4 sm:size-5 xl:size-6" aria-hidden />
          <span className="text-[9px] sm:text-[10px] xl:text-[11px] font-bold uppercase leading-[1.12]">{String(title)}<br />{String(line)}</span>
        </div>
      ))}
    </div>
  )
}

export function CheckoutReviews() {
  return (
    <div className="mt-10 space-y-6">
      <CheckoutPerks />
      {['Trinae', 'Quis'].map((name,i) => (
        <Image key={name} src={`/brand/checkout/p${i+1}.png`} width={751} height={506} unoptimized
          alt={`Trustpilot review by ${name}`} className="w-full h-auto" />
      ))}
      <details open className="group bg-[#f8f9fa] border border-[#e9ecef] rounded-xl text-[13px] text-[#374151]">
        <summary className="flex gap-3 items-center cursor-pointer p-3 text-sm font-semibold text-[#111]">
          <ShieldCheck className="size-8 p-1.5 rounded-full bg-[#e8f5e8] text-[#28a745]" />
          365d4u Guarantee
          <ChevronDown className="ml-auto size-5 group-open:rotate-180" />
        </summary>
        <p className="m-0 p-4 border-t border-[#e9ecef] leading-relaxed">
          We stand behind the quality of our jewelry. For details about repairs, replacements and our 1.5-year limited warranty, see our{' '}
          <Link href="/refund_returns" className="underline" target="_blank">Refund &amp; Warranty policy</Link>.
        </p>
      </details>
    </div>
  )
}

export const fieldStyle = 'block w-full h-[50px] lg:h-[56px] rounded-[6px] border border-[#ddd] bg-white px-2 lg:px-3 pt-3 lg:pt-4 text-base text-[#111] focus:outline-2 focus:outline-[#111] focus:outline-offset-0 scroll-mt-48'

export function CheckoutField({ id, label, ...props }: InputHTMLAttributes<HTMLInputElement> & {id:string; label:string}) {
  return (
    <label htmlFor={id} className="relative block min-w-0">
      <input className={fieldStyle+' peer placeholder:text-transparent'} id={id} data-testid={id} placeholder=" " {...props} />
      <span className="absolute left-2 lg:left-3 top-1 lg:top-1.5 text-[11px] lg:text-xs text-[#595959] transition-all pointer-events-none peer-placeholder-shown:top-3 peer-placeholder-shown:text-sm lg:peer-placeholder-shown:top-4 lg:peer-placeholder-shown:text-base peer-focus:top-1 peer-focus:text-[11px] lg:peer-focus:top-1.5 lg:peer-focus:text-xs">
        {label}
      </span>
    </label>
  )
}

type Address = StorefrontCartAddress
export function CheckoutAddress({ kind, value, countries, onChange, saved, invalidId }: {
  kind:'shipping'|'billing'; value:Address; countries: {iso_2:string;display_name:string}[]
  onChange:(data:Address)=>void; saved:boolean; invalidId?:string
}) {
  const [editing,setEditing]=useState(false)
  const [apartment,setApartment]=useState(false)
  const us = value.country_code==='US', ca = value.country_code==='CA'
  const edit = (next: Address) => {
    setEditing(true)
    onChange(next)
  }
  const validation = (id: string) => invalidId === id
    ? { 'aria-invalid': true, 'aria-describedby': 'checkout-required-message' } : {}
  const field = (key:keyof Address, label:string, autoComplete:string, required=true) => (
    <CheckoutField id={kind+'-'+key.replaceAll('_','-')} label={required ? label + ' *' : label} type={key==='phone'?'tel':'text'}
      {...validation(kind+'-'+key.replaceAll('_','-'))}
      autoComplete={kind+' '+autoComplete} required={required} value={value[key]}
      onChange={e=>edit({...value,[key]:e.target.value})} />
  )
  return (
    <section className="flex flex-col gap-3 lg:gap-4">
      <h2 className={checkoutUI.heading}>{kind==='shipping'?'Delivery':'Billing address'}</h2>
      <p className="m-0 text-[13px] lg:text-base">{kind==='shipping'?'Enter the address where you want your order delivered.':'Enter the billing address that matches your payment method.'}</p>
      {saved && !editing ? (
        <div className="flex justify-between items-start border border-[#ddd] rounded p-4 text-sm">
          <div className="min-w-0 break-words">
            <strong>{value.first_name} {value.last_name}</strong><br />
            {[value.address_1,value.address_2,value.city,value.province,value.postal_code,
              countries.find(c=>c.iso_2.toUpperCase()===value.country_code)?.display_name || value.country_code].filter(Boolean).join(', ')}
            <br />{value.phone}
          </div>
          <button type="button" className="ml-4 underline cursor-pointer" onClick={()=>setEditing(true)}>Edit</button>
        </div>
      ) : (
        <div className="space-y-2.5 lg:space-y-4">
          <label className="relative block">
            <span className="absolute left-2 lg:left-3 top-1 lg:top-1.5 text-[11px] lg:text-xs text-[#595959] pointer-events-none">Country/Region *</span>
            <select id={kind+'-country'} data-testid={kind+'-country'} className={fieldStyle} required
              {...validation(kind+'-country')}
              autoComplete={kind+' country'} value={value.country_code}
              onChange={e=>edit({...value,country_code:e.target.value.toUpperCase(),province:'',postal_code:''})}>
              <option value="">Select a country or region</option>
              {countries.map(c=><option key={c.iso_2} value={c.iso_2.toUpperCase()}>{c.display_name} ({c.iso_2.toUpperCase()})</option>)}
            </select>
          </label>
          <div className="grid grid-cols-2 gap-2.5 lg:gap-4">
            {field('first_name','First name','given-name')}
            {field('last_name','Last name','family-name')}
          </div>
          {field('address_1','Address','address-line1')}
          {apartment || value.address_2
            ? field('address_2','Apartment, suite, etc. (optional)','address-line2',false)
            : <button type="button" className="text-sm lg:text-base cursor-pointer hover:underline"
                onClick={()=>setApartment(true)}>+ Add apartment, suite, etc.</button>}
          <div className="grid grid-cols-2 gap-2.5 lg:gap-4">
            {field('city','City','address-level2')}
            {us ? (
              <label className="relative block">
                <span className="absolute left-2 lg:left-3 top-1 lg:top-1.5 text-[11px] lg:text-xs text-[#595959] pointer-events-none">State *</span>
                <select className={fieldStyle} id={kind+'-province'} data-testid={kind+'-province'} required
                  {...validation(kind+'-province')}
                  autoComplete={kind+' address-level1'} value={value.province}
                  onChange={e=>edit({...value,province:e.target.value})}>
                  <option value="">Select state</option>
                  {value.province && !Object.hasOwn(states,value.province) && <option value={value.province}>{value.province}</option>}
                  {Object.entries(states).map(([code,name])=><option key={code} value={code}>{name}</option>)}
                </select>
              </label>
            ) : field('province',ca?'Province':'State / Region','address-level1',ca)}
            {field('postal_code',us?'ZIP Code':'Postal code','postal-code',us||ca)}
            {field('phone','Phone','tel')}
          </div>
        </div>
      )}
    </section>
  )
}
