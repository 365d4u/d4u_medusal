'use client'

import { formatMoney } from '@/lib/format'
import type { PublicOrderStage } from '@/lib/store-api'

const STAGE_COPY: Record<
  1 | 2 | 3 | 4,
  { title: string; subtitle: string }
> = {
  1: {
    title: 'Concept Sketch',
    subtitle: 'Complimentary hand-drawn proportions & stone direction',
  },
  2: {
    title: '3D CAD Design',
    subtitle: 'Complimentary photorealistic 3D renderings & setting review',
  },
  3: {
    title: 'Fine Jewelry Production',
    subtitle: 'Precious metal casting, stone setting & master bench finishing',
  },
  4: {
    title: 'Final Inspection & Insured Delivery',
    subtitle: 'Quality certification, presentation box & signature courier',
  },
}

interface StageTimelineProps {
  stages: PublicOrderStage[]
  currencyCode: string
  currentStage: number
  stageStarted: boolean
}

export function StageTimeline({
  stages,
  currencyCode,
  currentStage,
  stageStarted,
}: StageTimelineProps) {
  return (
    <div className="space-y-4">
      {stages.map((stage) => {
        const meta = STAGE_COPY[stage.stage_no]
        const isCurrentActive =
          stageStarted && stage.stage_no === currentStage && stage.is_already_unlocked

        const badge = stage.is_already_unlocked
          ? {
              label: isCurrentActive ? 'In Progress' : 'Unlocked',
              className:
                'bg-[#ECF6F2] text-[#1F6F54] border border-[#1F6F54]/20',
            }
          : stage.is_threshold_met
            ? {
                label: 'Milestone Funded',
                className:
                  'bg-[#F7F1E4] text-[#A88443] border border-[#C4A265]/40',
              }
            : {
                label: 'Awaiting Milestone',
                className:
                  'bg-[#F5F1EA] text-[#5D564E] border border-[#E8E2D8]',
              }

        return (
          <div
            key={stage.stage_no}
            className={`rounded-xl border p-4 sm:p-5 transition-colors ${
              isCurrentActive
                ? 'border-[#C4A265] bg-[#FFFFFF] shadow-sm'
                : stage.is_already_unlocked
                  ? 'border-[#1F6F54]/25 bg-[#FFFFFF]'
                  : 'border-[#E8E2D8] bg-[#FAF8F5]/70'
            }`}
          >
            <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-3">
              <div className="flex items-start gap-3.5">
                <div
                  className={`mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-full text-xs font-semibold tabular-nums ${
                    stage.is_already_unlocked
                      ? 'bg-[#1F6F54] text-white'
                      : stage.is_threshold_met
                        ? 'bg-[#C4A265] text-white'
                        : 'border border-[#D7CEC0] bg-white text-[#8C8377]'
                  }`}
                >
                  {stage.is_already_unlocked ? '✓' : stage.stage_no}
                </div>
                <div>
                  <div className="flex flex-wrap items-center gap-2">
                    <h3 className="font-editorial text-base text-[#171513]">
                      Stage {stage.stage_no} · {meta.title}
                    </h3>
                    <span
                      className={`inline-flex items-center rounded-full px-2.5 py-0.5 text-[11px] font-medium ${badge.className}`}
                    >
                      {badge.label}
                    </span>
                  </div>
                  <p className="mt-1 text-xs sm:text-sm text-[#5D564E]">
                    {meta.subtitle}
                  </p>
                </div>
              </div>

              <div className="sm:text-right pl-11 sm:pl-0 shrink-0">
                <p className="text-[11px] uppercase tracking-[0.12em] text-[#8C8377]">
                  Milestone Target
                </p>
                <p className="text-sm font-semibold text-[#171513] tabular-nums mt-0.5">
                  {formatMoney(stage.unlock_threshold_cents, currencyCode)}
                </p>
                {stage.shortfall_cents > 0 ? (
                  <p className="mt-1 text-xs font-medium text-[#9A5B13] tabular-nums">
                    {formatMoney(stage.shortfall_cents, currencyCode)} remaining to unlock
                  </p>
                ) : (
                  <p className="mt-1 text-xs font-medium text-[#1F6F54]">
                    Milestone target met
                  </p>
                )}
              </div>
            </div>
          </div>
        )
      })}
    </div>
  )
}
