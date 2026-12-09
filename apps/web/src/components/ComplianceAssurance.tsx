export function ComplianceAssurance({ compact = false }: { compact?: boolean }) {
  return (
    <div
      className={`rounded-xl border border-[#E8E2D8] bg-[#F7F1E4]/55 ${
        compact ? 'p-3.5' : 'p-4 sm:p-5'
      }`}
    >
      <p className="text-[11px] font-semibold tracking-[0.16em] uppercase text-[#A88443]">
        Maison Bespoke Guarantee
      </p>
      <p className="mt-1.5 text-xs sm:text-[13px] leading-relaxed text-[#5D564E]">
        Every payment applies directly toward your{' '}
        <span className="font-medium text-[#171513]">
          Custom Handcrafted Fine Jewelry
        </span>{' '}
        commission with{' '}
        <span className="font-medium text-[#171513]">
          Insured Physical Delivery
        </span>
        . Concept sketches and 3D CAD previews are provided as{' '}
        <span className="font-medium text-[#171513]">
          Complimentary Design &amp; 3D Previews
        </span>{' '}
        included with your physical jewelry piece.
      </p>
    </div>
  )
}
