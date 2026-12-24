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

  const specificProcess = product.isCustomQuote
    ? policies.processCustom
    : product.isFlashSale
      ? policies.processFlashSale
      : product.isSemiCustom
        ? policies.processSemiDeposit
        : undefined
  const processBlocks = specificProcess?.length ? specificProcess : policies.processStandard

  if (processBlocks.length > 0) {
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
