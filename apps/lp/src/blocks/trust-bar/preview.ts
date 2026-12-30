import type { LpTrustBarBlock } from '../../../../../packages/contracts/src/lp-blocks'

export const trustBarPreviews: Record<LpTrustBarBlock['variant'], LpTrustBarBlock> = {
  'inline-metrics': {
    type: 'trust-bar',
    variant: 'inline-metrics',
    ariaLabel: 'Atelier Craftsmanship Metrics',
    items: [
      { value: '48 Hours', label: 'First 3D CAD render turnaround' },
      { value: '100%', label: 'Hand-set micro-pavé under microscope' },
      { value: '585 / 750', label: 'Hallmarked 14K & 18K solid gold' },
      { value: '12–20 Days', label: 'Insured worldwide studio delivery' },
    ],
  },
  'atelier-badges': {
    type: 'trust-bar',
    variant: 'atelier-badges',
    ariaLabel: 'Atelier Guarantees',
    items: [
      {
        badge: 'CAD Precision',
        value: '48h Render',
        label: 'Unlimited 3D revisions',
        detail: 'Casting never starts until you approve exact proportions.',
      },
      {
        badge: 'XRF Verified',
        value: '14K & 18K',
        label: 'Solid gold purity',
        detail: 'Hallmarked precious alloys verified before dispatch.',
      },
      {
        badge: 'Bench Setting',
        value: 'VVS Fire',
        label: 'Microscope pavé',
        detail: 'Every stone matched for optical brilliance and symmetry.',
      },
      {
        badge: 'Global Express',
        value: '100% Insured',
        label: 'Tracked door-to-door',
        detail: 'Signature-required delivery with full transit coverage.',
      },
    ],
  },
}
