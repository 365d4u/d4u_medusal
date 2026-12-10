'use client'

import type { CustomOrderDbStatus, PublicOrderStage } from '@/lib/store-api'
import { Badge, type BadgeVariant } from '@/components/ui/Badge'
import { MoneyText } from '@/components/ui/MoneyText'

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
    subtitle: 'Quality inspection, presentation box & insured signature courier',
  },
}

interface StageTimelineProps {
  stages: PublicOrderStage[]
  currencyCode: string
  currentStage: number
  stageStarted: boolean
  orderStatus?: CustomOrderDbStatus
}

export function StageTimeline({
  stages,
  currencyCode,
  currentStage,
  stageStarted,
  orderStatus,
}: StageTimelineProps) {
  return (
    <div className="space-y-3.5">
      {stages.map((stage) => {
        const meta = STAGE_COPY[stage.stage_no]
        const isFinalDelivered =
          stage.stage_no === 4 && orderStatus === 'completed'
        const isFinalShipped =
          stage.stage_no === 4 && orderStatus === 'shipped'
        const isCurrentActive =
          orderStatus !== 'completed' &&
          orderStatus !== 'shipped' &&
          stageStarted &&
          stage.stage_no === currentStage &&
          stage.is_already_unlocked

        const badge: { label: string; variant: BadgeVariant } =
          isFinalDelivered
            ? { label: 'Delivered', variant: 'success' }
            : isFinalShipped
              ? { label: 'Shipped', variant: 'dark' }
              : stage.is_already_unlocked
                ? {
                    label: isCurrentActive ? 'In Progress' : 'Unlocked',
                    variant: 'success',
                  }
                : stage.is_threshold_met
                  ? {
                      label: 'Milestone Funded',
                      variant: 'dark',
                    }
                  : {
                      label: 'Awaiting Milestone',
                      variant: 'neutral',
                    }

        return (
          <div
            key={stage.stage_no}
            className={`rounded-xl border p-4 sm:p-5 transition-colors ${
              isCurrentActive
                ? 'border-[#0B0B0B] bg-white'
                : stage.is_already_unlocked
                  ? 'border-[#15803D]/30 bg-white'
                  : 'border-[#E5E5E5] bg-[#F6F6F6]/75'
            }`}
          >
            <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-3">
              <div className="flex items-start gap-3.5">
                <div
                  className={`mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-full text-xs font-semibold tabular-nums ${
                    stage.is_already_unlocked
                      ? 'bg-[#15803D] text-white'
                      : stage.is_threshold_met
                        ? 'bg-[#0B0B0B] text-white'
                        : 'border border-[#D4D4D4] bg-white text-[#595959]'
                  }`}
                >
                  {stage.is_already_unlocked ? '✓' : stage.stage_no}
                </div>
                <div>
                  <div className="flex flex-wrap items-center gap-2">
                    <h3 className="text-sm sm:text-base font-semibold text-[#0B0B0B]">
                      Stage {stage.stage_no} · {meta.title}
                    </h3>
                    <Badge variant={badge.variant}>{badge.label}</Badge>
                  </div>
                  <p className="mt-1 text-xs sm:text-sm text-[#595959]">
                    {meta.subtitle}
                  </p>
                </div>
              </div>

              <div className="sm:text-right pl-11 sm:pl-0 shrink-0">
                <p className="text-[11px] uppercase tracking-[0.08em] text-[#737373]">
                  Milestone Target
                </p>
                <p className="text-sm font-semibold text-[#0B0B0B] mt-0.5">
                  <MoneyText
                    cents={stage.unlock_threshold_cents}
                    currencyCode={currencyCode}
                  />
                </p>
                {stage.shortfall_cents > 0 ? (
                  <p className="mt-1 text-xs font-medium text-[#B45309]">
                    <MoneyText
                      cents={stage.shortfall_cents}
                      currencyCode={currencyCode}
                    />{' '}
                    remaining to unlock
                  </p>
                ) : (
                  <p className="mt-1 text-xs font-medium text-[#15803D]">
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
