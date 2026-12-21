import Image from 'next/image'
import { installmentMethod } from '@/lib/installments'

const cardBrands = ['VISA', 'Mastercard', 'Maestro', 'American', 'Electron', 'JCB', 'Diners', 'Discover', 'UnionPay']
const compactCardBrands = ['VISA', 'Mastercard', 'American']

export function InstallmentBadge({ provider, compact = false }: { provider: string; compact?: boolean }) {
  const method = installmentMethod(provider)
  if (provider === 'pp_oceanpayment_oceanpayment') return (
    <span className="inline-flex flex-wrap gap-1.5 items-center">
      {(compact ? compactCardBrands : cardBrands).map(name =>
        <Image key={name} src={`/brand/checkout/${name}.png`} alt={compact ? '' : name} unoptimized width={25} height={16} className="h-3.5 w-auto" />)}
    </span>
  )
  if (provider === 'pp_oceanpayment-applepay_oceanpayment') return <Image alt="" unoptimized width={38} height={24} src="/brand/checkout/applepay.svg" />
  if (provider === 'pp_paypal_paypal') return <Image alt="" unoptimized width={22} height={22} src="/brand/checkout/paypal.svg" />
  if (method === 'Afterpay') return <Image src="/brand/checkout/cash.svg" alt="" unoptimized width={23} height={16} />
  if (method === 'Klarna') return <Image src="/brand/klarna.svg" alt="" unoptimized width={45} height={19} />
  return null
}
