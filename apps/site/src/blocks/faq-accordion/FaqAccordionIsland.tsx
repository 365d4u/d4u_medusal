import { useState } from 'react'
import { ChevronDown } from 'lucide-react'

export interface FaqAccordionItem {
  question: string
  answer: string
}

export interface FaqAccordionIslandProps {
  items: readonly FaqAccordionItem[]
  defaultOpenIndex?: number
}

export default function FaqAccordionIsland({
  items,
  defaultOpenIndex = 0,
}: FaqAccordionIslandProps) {
  const [openIdx, setOpenIdx] = useState<number>(defaultOpenIndex)

  return (
    <div className="divide-y divide-[#E7E2DA] rounded-xl border border-[#E7E2DA] bg-[#FFFFFF]">
      {items.map((faq, idx) => {
        const isOpen = openIdx === idx
        return (
          <div key={faq.question} className="p-5 sm:p-6">
            <button
              type="button"
              onClick={() => setOpenIdx(isOpen ? -1 : idx)}
              aria-expanded={isOpen}
              className="w-full flex items-center justify-between gap-4 text-left bg-transparent border-0 p-0 cursor-pointer"
            >
              <span className="text-[15px] sm:text-[16px] font-semibold text-[#0B0B0B]">
                {faq.question}
              </span>
              <ChevronDown
                aria-hidden="true"
                className={`h-5 w-5 shrink-0 text-[#555555] transition-transform duration-150 ${
                  isOpen ? 'rotate-180 text-[#0B0B0B]' : ''
                }`}
              />
            </button>
            {isOpen && (
              <p className="mt-3 mb-0 text-[14px] leading-relaxed text-[#555555]">
                {faq.answer}
              </p>
            )}
          </div>
        )
      })}
    </div>
  )
}
