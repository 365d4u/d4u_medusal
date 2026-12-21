import type { ReactNode } from 'react'

export const checkoutUI = {
  page: '!max-w-[1250px] text-[#111]',
  columns: 'grid grid-cols-1 lg:grid-cols-[minmax(0,1.55fr)_minmax(0,1fr)] gap-8 lg:gap-[5%] items-start',
  heading: 'text-lg lg:text-[22px] font-semibold tracking-[-0.02em]',
  summary: 'min-w-0 rounded-xl border border-[#dedede] bg-white p-4 sm:p-6 flex flex-col gap-5',
  summaryTitle: 'text-lg font-semibold tracking-[-0.02em]',
  total: 'm-0 text-xl font-semibold text-[#111111] tabular-nums',
  methods: 'rounded-lg border border-[#ccc] divide-y divide-[#ddd]',
  action: '!rounded-md !min-h-12 !text-base !font-semibold',
}

export function CheckoutTitle({ children, detail, accessory }: {
  children: ReactNode
  detail?: ReactNode
  accessory?: ReactNode
}) {
  return (
    <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[#e5e5e5] pb-5">
      <div className="min-w-0">
        <h1 className="m-0 text-2xl sm:text-[32px] font-semibold leading-tight tracking-[-0.03em]">{children}</h1>
        {detail && <div className="mt-2 text-sm text-[#595959]">{detail}</div>}
      </div>
      {accessory}
    </div>
  )
}

export function SameBillingAddress({ id, checked, onChange }: {
  id?: string
  checked: boolean
  onChange: (checked: boolean) => void
}) {
  return (
    <label className="flex items-center gap-3 text-sm sm:text-base cursor-pointer">
      <input
        id={id}
        data-testid={id}
        type="checkbox"
        checked={checked}
        onChange={e => onChange(e.target.checked)}
        className="size-5 shrink-0 accent-black"
      />
      <span>Use same address for billing</span>
    </label>
  )
}
