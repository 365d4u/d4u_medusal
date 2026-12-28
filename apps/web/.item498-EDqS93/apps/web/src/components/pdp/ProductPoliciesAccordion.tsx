import { ChevronDown } from 'lucide-react'
import { StructuredBlocksView } from '@/components/storefront/StructuredBlocksView'
import type { GlobalPoliciesView, ProductDetailView } from '@/lib/catalog-api'

export interface ProductPoliciesAccordionProps {
  product: ProductDetailView
  policies: GlobalPoliciesView
}

interface AccordionSection {
  id: string
  title: string
  defaultOpen?: boolean
  content: React.ReactNode
}

const READY_TO_SHIP_PROCESS_HIGHLIGHTS = [
  { label: 'Exclusive Prices', detail: 'Exceptional Value' },
  { label: 'Only 1–3 Per Design', detail: 'Limited Availability' },
  { label: 'Ready to Ship', detail: 'No Production Wait' },
  { label: 'Fresh Styles', detail: 'New Designs, No Restocks' },
] as const

function ReadyToShipProcessDetails() {
  return (
    <div
      data-rts-process-details="true"
      className="min-w-0 break-words space-y-3 text-[14px] leading-[1.7] text-[#404040]"
    >
      <div className="space-y-1">
        <p className="m-0 text-[12px] font-semibold uppercase tracking-[0.12em] text-[#111111]">
          EXCLUSIVE READY-TO-SHIP
        </p>
        <p className="m-0 text-[15px] font-semibold text-[#111111]">
          Premium Craftsmanship. Exclusive Prices.
        </p>
      </div>
      <p className="m-0">
        An invitation-only collection for new customers to experience our
        craftsmanship before a custom order, and for loyal customers who want
        something fresh without the wait.
      </p>
      <ul className="m-0 list-disc pl-5 space-y-1.5">
        {READY_TO_SHIP_PROCESS_HIGHLIGHTS.map((item) => (
          <li key={item.label}>
            <strong className="font-semibold text-[#111111]">
              {item.label}
            </strong>{' '}
            — {item.detail}
          </li>
        ))}
      </ul>
      <p className="m-0 border-t border-[#ece9e2] pt-3 text-[13px] text-[#555555]">
        $35 International Express Shipping for Separate Shipments · Estimated
        3–5 Business Days
      </p>
    </div>
  )
}

/**
 * Accessible native `<details>/<summary>` accordions for PDP product description,
 * specifications, and global studio policies (ZERO `dangerouslySetInnerHTML`).
 */
export function ProductPoliciesAccordion({
  product,
  policies,
}: ProductPoliciesAccordionProps) {
  const sections: AccordionSection[] = []

  if (product.descriptionBlocks.length > 0) {
    sections.push({
      id: 'description',
      title: 'Description & Details',
      defaultOpen: true,
      content: <StructuredBlocksView blocks={product.descriptionBlocks} />,
    })
  }

  if (product.specificationBlocks.length > 0) {
    sections.push({
      id: 'specifications',
      title: 'Specifications',
      defaultOpen: product.descriptionBlocks.length === 0,
      content: <StructuredBlocksView blocks={product.specificationBlocks} />,
    })
  }

  const isReadyToShipStandard =
    Boolean(product.isReadyToShip) &&
    !product.isCustomQuote &&
    !product.isSemiCustom &&
    !product.isFlashSale

  const specificProcess = product.isCustomQuote
    ? policies.processCustom
    : product.isFlashSale
      ? policies.processFlashSale
      : product.isSemiCustom
        ? policies.processSemiDeposit
        : undefined
  const processBlocks = specificProcess?.length ? specificProcess : policies.processStandard

  if (isReadyToShipStandard) {
    sections.push({
      id: 'process',
      title: 'Process Details',
      content: <ReadyToShipProcessDetails />,
    })
  } else if (processBlocks.length > 0) {
    sections.push({
      id: 'process',
      title: product.isCustomQuote
        ? 'Custom Production Process'
        : 'Process Details',
      content: <StructuredBlocksView blocks={processBlocks} />,
    })
  }

  if (policies.shipping.length > 0) {
    sections.push({
      id: 'shipping',
      title: 'Shipping Policy',
      content: <StructuredBlocksView blocks={policies.shipping} />,
    })
  }

  if (policies.refundReturns.length > 0) {
    sections.push({
      id: 'refund-warranty',
      title: 'Refund & Returns',
      content: <StructuredBlocksView blocks={policies.refundReturns} />,
    })
  }

  const faqList =
    product.isReadyToShip && policies.readyToShipFaqs.length > 0
      ? policies.readyToShipFaqs
      : policies.faqs

  if (faqList.length > 0) {
    sections.push({
      id: 'faqs',
      title: 'FAQs',
      content: (
        <div className="space-y-4">
          {faqList === policies.faqs && policies.faqDescription?.length ? (
            <StructuredBlocksView blocks={policies.faqDescription} />
          ) : null}
          {faqList.map((item, idx) => (
            <div key={idx} className="space-y-1">
              <h4 className="m-0 text-[14px] font-semibold text-[#111111]">
                {item.question}
              </h4>
              <StructuredBlocksView blocks={item.answerBlocks} />
            </div>
          ))}
        </div>
      ),
    })
  }

  if (sections.length === 0) return null

  return (
    <section
      aria-label="Product details and policies"
      className="mt-14 border-t border-[#ece9e2] divide-y divide-[#ece9e2]"
    >
      {sections.map((section) => (
        <details
          key={section.id}
          open={section.defaultOpen}
          className="group py-4"
        >
          <summary className="flex cursor-pointer list-none items-center justify-between gap-4 py-1 text-[16px] font-semibold text-[#111111] select-none [&::-webkit-details-marker]:hidden">
            <span>{section.title}</span>
            <ChevronDown
              className="h-4 w-4 text-[#555555] transition-transform duration-200 group-open:rotate-180 shrink-0"
              strokeWidth={1.8}
            />
          </summary>
          <div className="pt-4 pb-2">{section.content}</div>
        </details>
      ))}
    </section>
  )
}
