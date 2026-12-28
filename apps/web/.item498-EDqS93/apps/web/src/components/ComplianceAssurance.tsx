import { Card } from '@/components/ui/Card'

export function ComplianceAssurance({
  compact = false,
  includesShippingFee = false,
}: {
  compact?: boolean
  includesShippingFee?: boolean
}) {
  return (
    <Card tone="subtle" padding={compact ? 'sm' : 'md'}>
      <p className="text-[11px] font-semibold tracking-[0.12em] uppercase text-[#0B0B0B]">
        365D4U Craftsmanship Guarantee
      </p>
      <p className="mt-1.5 text-xs sm:text-[13px] leading-relaxed text-[#595959]">
        {includesShippingFee ? (
          <>
            Jewelry item payments apply directly toward your{' '}
            <span className="font-semibold text-[#111111]">
              Custom Handcrafted Fine Jewelry
            </span>{' '}
            commission with{' '}
            <span className="font-semibold text-[#111111]">
              Insured Physical Delivery
            </span>
            , while shipping fees and logistics upgrades are billed separately for
            delivery arrangements. Concept sketches and 3D CAD previews are
            provided as{' '}
            <span className="font-semibold text-[#111111]">
              Complimentary Design &amp; 3D Previews
            </span>{' '}
            included with your physical jewelry piece.
          </>
        ) : (
          <>
            Every payment applies directly toward your{' '}
            <span className="font-semibold text-[#111111]">
              Custom Handcrafted Fine Jewelry
            </span>{' '}
            commission with{' '}
            <span className="font-semibold text-[#111111]">
              Insured Physical Delivery
            </span>
            . Concept sketches and 3D CAD previews are provided as{' '}
            <span className="font-semibold text-[#111111]">
              Complimentary Design &amp; 3D Previews
            </span>{' '}
            included with your physical jewelry piece.
          </>
        )}
      </p>
    </Card>
  )
}
