import type { LpProcessStepsBlock } from '../../../../../packages/contracts/src/lp-blocks'

const baseSteps = [
  {
    step: '01',
    title: 'Flat Concept & Sketch',
    duration: 'Within 24h',
    summary:
      'Share a drawing, crest, monogram, or reference photo. Our designers confirm proportion, bail fit, and metal options within 24 hours.',
  },
  {
    step: '02',
    title: '3D CAD Render Approval',
    duration: '48 Hours',
    summary:
      'Review photoreal 3D angles with exact millimeter dimensions and stone counts. Unlimited refinements until you sign off.',
  },
  {
    step: '03',
    title: 'Master Casting & Hand-Setting',
    duration: '8–14 Days',
    summary:
      'Lost-wax cast in hallmarked 14K/18K solid gold or 925 silver, then micro-pavé set under microscope by senior bench jewelers.',
  },
  {
    step: '04',
    title: 'Insured Worldwide Delivery',
    duration: '3–5 Days Express',
    summary:
      'Dispatched with quality macro photos, XRF purity verification, and fully insured express delivery to your door.',
  },
]

export const processStepsPreviews: Record<LpProcessStepsBlock['variant'], LpProcessStepsBlock> = {
  'four-step-grid': {
    type: 'process-steps',
    variant: 'four-step-grid',
    eyebrow: 'The Bespoke Workflow',
    title: 'Four Transparent Stages. Zero Guesswork.',
    steps: baseSteps,
  },
  'numbered-list': {
    type: 'process-steps',
    variant: 'numbered-list',
    eyebrow: 'Atelier Milestones',
    title: 'From First Sketch to Signed Delivery',
    subtitle: 'Receive macro bench updates at every production milestone.',
    steps: baseSteps,
  },
}
