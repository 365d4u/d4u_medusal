import type { StructuredContentBlock } from '../../kit/pdp-shared'

export interface StructuredBlocksViewProps {
  blocks: readonly StructuredContentBlock[]
  className?: string
}

/**
 * Safe structured renderer for product descriptions, specifications, and
 * global studio policies. Strictly zero `dangerouslySetInnerHTML`.
 */
export function StructuredBlocksView({
  blocks,
  className = '',
}: StructuredBlocksViewProps) {
  if (blocks.length === 0) return null

  return (
    <div
      className={`min-w-0 break-words [overflow-wrap:anywhere] space-y-3 text-[14px] leading-[1.7] text-[#404040] ${className}`}
    >
      {blocks.map((block, idx) => {
        if (block.type === 'heading' && block.text) {
          return (
            <h4
              key={idx}
              className="m-0 text-[14px] font-semibold text-[#111111] pt-1 tracking-[0.01em]"
            >
              {block.text}
            </h4>
          )
        }
        if (block.type === 'list' && block.items && block.items.length > 0) {
          return (
            <ul key={idx} className="m-0 list-disc pl-5 space-y-1.5">
              {block.items.map((item, liIdx) => (
                <li key={liIdx}>{item}</li>
              ))}
            </ul>
          )
        }
        if (block.type === 'kv' && block.rows && block.rows.length > 0) {
          return (
            <dl
              key={idx}
              className="m-0 divide-y divide-[#eeeeee] border-y border-[#eeeeee]"
            >
              {block.rows.map((row, rowIdx) => (
                <div
                  key={rowIdx}
                  className="grid grid-cols-1 sm:grid-cols-3 gap-1 sm:gap-4 py-2.5 text-[13.5px]"
                >
                  <dt className="font-medium text-[#111111]">{row.label}</dt>
                  <dd className="sm:col-span-2 text-[#555555] m-0">{row.value}</dd>
                </div>
              ))}
            </dl>
          )
        }
        if (block.text) {
          return (
            <p key={idx} className="m-0">
              {block.text}
            </p>
          )
        }
        return null
      })}
    </div>
  )
}
