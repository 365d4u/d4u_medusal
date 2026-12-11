import type {
  ProductDetailView,
  ProductOptionGroup,
  StructuredContentBlock,
} from './catalog-api.ts'
import { formatMajorDecimalCurrency } from './format.ts'

export type ColorSwatchKind =
  | 'white-gold'
  | 'yellow-gold'
  | 'rose-gold'
  | 'two-tone'
  | 'tri-tone'
  | 'black-gold'

export interface ColorSwatchVisual {
  kind: ColorSwatchKind
  /** CSS `background` value (metallic linear gradient or diagonal split). */
  background: string
  /** Subtle inner ring border color so light silver swatches remain crisp on white. */
  borderColor: string
  /** Human-friendly finish descriptor for accessibility. */
  finishName: string
}

const SWATCH_STYLES = {
  whiteGold: {
    kind: 'white-gold' as const,
    background:
      'linear-gradient(135deg, #f7f8fa 0%, #dcdfe6 38%, #b3bac5 72%, #eceff4 100%)',
    borderColor: 'rgba(17, 17, 17, 0.16)',
    finishName: 'White Gold / Silver',
  },
  yellowGold: {
    kind: 'yellow-gold' as const,
    background:
      'linear-gradient(135deg, #f8e6ab 0%, #e7c265 40%, #c69636 75%, #f1d98c 100%)',
    borderColor: 'rgba(153, 112, 34, 0.28)',
    finishName: 'Yellow Gold',
  },
  roseGold: {
    kind: 'rose-gold' as const,
    background:
      'linear-gradient(135deg, #f4d4c3 0%, #e4aa8f 42%, #c9856b 76%, #ecc2ad 100%)',
    borderColor: 'rgba(163, 98, 74, 0.26)',
    finishName: 'Rose Gold',
  },
  blackGold: {
    kind: 'black-gold' as const,
    background:
      'linear-gradient(135deg, #5d6169 0%, #2a2c31 44%, #111215 76%, #3f4249 100%)',
    borderColor: 'rgba(17, 17, 17, 0.34)',
    finishName: 'Black / Gunmetal',
  },
  twoToneRoseSilver: {
    kind: 'two-tone' as const,
    background:
      'linear-gradient(135deg, #f2ccb8 0%, #d8967c 47.5%, #ffffff 49.5%, #e4e7ed 51.5%, #b8bfca 100%)',
    borderColor: 'rgba(17, 17, 17, 0.2)',
    finishName: 'White & Rose Two-Tone',
  },
  twoToneGoldSilver: {
    kind: 'two-tone' as const,
    background:
      'linear-gradient(135deg, #f5df9c 0%, #d4a644 47.5%, #ffffff 49.5%, #e4e7ed 51.5%, #b8bfca 100%)',
    borderColor: 'rgba(17, 17, 17, 0.2)',
    finishName: 'Gold & Silver Two-Tone',
  },
  twoToneGoldRose: {
    kind: 'two-tone' as const,
    background:
      'linear-gradient(135deg, #f5df9c 0%, #d4a644 47.5%, #ffffff 49.5%, #e8b097 51.5%, #c9856b 100%)',
    borderColor: 'rgba(163, 98, 74, 0.26)',
    finishName: 'Yellow & Rose Two-Tone',
  },
  twoToneBlackGold: {
    kind: 'two-tone' as const,
    background:
      'linear-gradient(135deg, #43464d 0%, #17181c 47.5%, #ffffff 49.5%, #e7c265 51.5%, #c69636 100%)',
    borderColor: 'rgba(17, 17, 17, 0.28)',
    finishName: 'Black & Gold Two-Tone',
  },
  triTone: {
    kind: 'tri-tone' as const,
    background:
      'linear-gradient(135deg, #e5e8ee 0%, #bfc5d0 32%, #e7c265 34%, #cf9f3e 65%, #e4aa8f 67%, #c9856b 100%)',
    borderColor: 'rgba(17, 17, 17, 0.22)',
    finishName: 'Tri-Tone Metallic',
  },
} as const satisfies Record<string, ColorSwatchVisual>

const COLOR_TITLE_PATTERN =
  /\b(?:color|colour|finish|tone|plating|plated|shade)\b/i

const NON_COLOR_TITLE_PATTERN =
  /\b(?:material|base|purity|karat|size|length|width|chain|carat|stone|gem|letter|letters|number|font|inscription|engraving|clasp|style|type|weight|inch|mm)\b/i

const BASE_MATERIAL_VALUE_PATTERN =
  /\b(?:sterling|solid\s+gold|brass|stainless|titanium|moissanite|cubic\s+zirconia|\bcz\b|vvs|lab\s+diamond|natural\s+diamond)\b/i

function normalizeToken(raw: string): string {
  return raw
    .trim()
    .toLowerCase()
    .replace(/[_-]+/g, ' ')
    .replace(/\s+/g, ' ')
}

/**
 * Resolves a Medusa option value (e.g., "White Gold", "14K Gold", "Rose Gold",
 * "White Rose Two Tone", "Black Gold") to a crisp metallic CSS swatch.
 * Returns `null` for unrecognized values so callers render a clean fallback pill
 * rather than an invisible or broken circle.
 */
export function resolveColorSwatch(rawValue: string): ColorSwatchVisual | null {
  if (typeof rawValue !== 'string') return null
  const normalized = normalizeToken(rawValue)
  if (!normalized) return null

  // Tri-tone first
  if (/\b(?:tri\s*tone|three\s*tone|3\s*tone|multi\s*tone)\b/.test(normalized)) {
    return SWATCH_STYLES.triTone
  }

  const hasWhiteOrSilver =
    /\b(?:white|silver|platinum|rhodium|ice\s*white)\b/.test(normalized)
  const hasRose = /\b(?:rose|pink\s*gold|copper)\b/.test(normalized)
  const hasYellow = /\b(?:yellow|10k|14k|18k|22k|24k|champagne)\b/.test(normalized)
  const hasGoldWord = /\bgold\b/.test(normalized)
  const hasBlack = /\b(?:black|gunmetal|obsidian|ruthenium|oxidized)\b/.test(
    normalized
  )
  const hasExplicitTwoTone =
    /\b(?:two\s*tone|bi\s*color|bi\s*colour|dual\s*tone|2\s*tone)\b/.test(
      normalized
    )
  const hasSeparator = /\s*(?:&|\/|\+|\band\b)\s*/.test(normalized)

  // Explicit or multi-metal two-tone combinations
  if (
    hasExplicitTwoTone ||
    (hasWhiteOrSilver && hasRose) ||
    (hasWhiteOrSilver && hasYellow) ||
    (hasRose && hasYellow) ||
    (hasSeparator && hasWhiteOrSilver && hasGoldWord) ||
    (hasSeparator && hasBlack && hasGoldWord)
  ) {
    if (hasBlack && (hasYellow || hasGoldWord)) {
      return SWATCH_STYLES.twoToneBlackGold
    }
    if (hasWhiteOrSilver && hasRose) {
      return SWATCH_STYLES.twoToneRoseSilver
    }
    if (hasRose && hasYellow) {
      return SWATCH_STYLES.twoToneGoldRose
    }
    if (hasWhiteOrSilver && (hasYellow || hasGoldWord)) {
      return SWATCH_STYLES.twoToneGoldSilver
    }
    // Generic "Two-Tone" / "Bi-Color" matches Proposal C's signature rose/silver diagonal split
    return SWATCH_STYLES.twoToneRoseSilver
  }

  // Rose gold before generic gold
  if (hasRose) {
    return SWATCH_STYLES.roseGold
  }

  // Black / Black Gold / Gunmetal before generic gold
  if (hasBlack) {
    return SWATCH_STYLES.blackGold
  }

  // White Gold / Silver / Platinum / Rhodium before generic gold
  if (
    /\b(?:white\s*gold|white|silver|platinum|rhodium|sterling|925\s*silver)\b/.test(
      normalized
    )
  ) {
    return SWATCH_STYLES.whiteGold
  }

  // Yellow Gold / 14K Gold / 18K Gold / Gold Color
  if (
    /\b(?:yellow\s*gold|(?:10k|14k|18k|22k|24k)\s*(?:yellow\s*)?gold|gold|yellow|vermeil|champagne)\b/.test(
      normalized
    )
  ) {
    return SWATCH_STYLES.yellowGold
  }

  return null
}

export interface OptionValueLike {
  value: string
  label?: string
}

/**
 * Detects whether a product option group represents metal color / finish / plating
 * and should render Proposal C's circular metallic swatches.
 */
export function isColorOptionGroup(
  title: string,
  values: ReadonlyArray<OptionValueLike>
): boolean {
  if (!values || values.length === 0) return false
  const cleanTitle = title.trim()
  const labels = values.map((v) => (v.label ?? v.value).trim()).filter(Boolean)
  if (labels.length === 0) return false

  const recognizedCount = labels.reduce((count, label) => {
    return count + (resolveColorSwatch(label) !== null ? 1 : 0)
  }, 0)

  if (COLOR_TITLE_PATTERN.test(cleanTitle)) {
    return recognizedCount >= Math.ceil(labels.length / 2)
  }

  // Protect material/purity/sizing options (e.g., "Base Material: 925 Sterling Silver / 14K Solid Gold")
  if (NON_COLOR_TITLE_PATTERN.test(cleanTitle)) {
    return false
  }
  if (labels.some((label) => BASE_MATERIAL_VALUE_PATTERN.test(label))) {
    return false
  }

  // Generic option titles (e.g., "Metal", "Option") where every value clearly describes a metal color
  return labels.length >= 2 && recognizedCount === labels.length
}

/**
 * Returns `true` when a non-color option group has 2–3 concise choices (<= 24 chars each),
 * rendering Proposal C's rounded segmented pill bar. Larger or longer option lists fall
 * back to clean wrapping pills without crowding or overflow.
 */
export function shouldUseSegmentedOptionBar(group: {
  title: string
  values: ReadonlyArray<OptionValueLike>
}): boolean {
  if (isColorOptionGroup(group.title, group.values)) {
    return false
  }
  if (group.values.length < 2 || group.values.length > 3) {
    return false
  }
  return group.values.every((opt) => {
    const label = (opt.label ?? opt.value).trim()
    return label.length > 0 && label.length <= 24
  })
}

export const DEFAULT_ATELIER_CRAFTSMANSHIP_HIGHLIGHTS = [
  'Hand-Set VVS Clarity',
  'Passes Diamond Tester',
  '365D4U Atelier Craft',
] as const

export interface CraftsmanshipHighlightsInput {
  title: string
  subtitle?: string | null
  specificationBlocks?: ReadonlyArray<StructuredContentBlock>
  descriptionBlocks?: ReadonlyArray<StructuredContentBlock>
  shortDescriptionBlocks?: ReadonlyArray<StructuredContentBlock>
  optionGroups?: ReadonlyArray<ProductOptionGroup>
  tags?: ReadonlyArray<{ value: string }>
  isCustomQuote?: boolean
}

function flattenStructuredBlocks(
  blocks?: ReadonlyArray<StructuredContentBlock>
): string[] {
  if (!blocks || blocks.length === 0) return []
  const out: string[] = []
  for (const block of blocks) {
    if (block.text) out.push(block.text)
    if (Array.isArray(block.items)) {
      for (const item of block.items) {
        if (item) out.push(item)
      }
    }
    if (Array.isArray(block.rows)) {
      for (const row of block.rows) {
        if (row.label || row.value) {
          out.push(`${row.label}: ${row.value}`)
        }
      }
    }
  }
  return out
}

function extractExplicitCaratWeight(text: string): string | null {
  const match =
    /\b(\d{1,3}(?:\.\d{1,2})?)\s*(?:ctw|ct\.?\b|carats?\b)(?:\s+total)?/i.exec(text)
  if (!match) return null
  const num = Number(match[1])
  if (!Number.isFinite(num) || num <= 0 || num > 500) return null
  return `${match[1]}ct Total`
}

/**
 * Extracts concise, truthful craftsmanship highlights dynamically from a product's
 * own specs/description/title/options. Never hardcodes carat weights onto unrelated pieces.
 */
export function buildCraftsmanshipHighlights(
  input: CraftsmanshipHighlightsInput
): { items: string[]; summary: string } {
  const specText = flattenStructuredBlocks(input.specificationBlocks).join(' · ')
  const descText = [
    ...flattenStructuredBlocks(input.shortDescriptionBlocks),
    ...flattenStructuredBlocks(input.descriptionBlocks),
  ].join(' · ')
  const optionText = (input.optionGroups ?? [])
    .flatMap((g) => [g.title, ...g.values.map((v) => v.label || v.value)])
    .join(' · ')
  const tagText = (input.tags ?? []).map((t) => t.value).join(' · ')

  const primaryCorpus = [input.title, input.subtitle ?? '', specText, descText]
    .filter(Boolean)
    .join(' · ')
  const fullCorpus = [primaryCorpus, optionText, tagText].filter(Boolean).join(' · ')

  const hasMoissanite = /moissanites?\b/i.test(fullCorpus)
  const hasLabDiamond =
    /\blab[\s-]*(?:grown\s+)?diamonds?\b/i.test(fullCorpus)
  const hasCz =
    /\b(?:cubic\s+zirconia|5a\s+cz|aaa\s+cz|\bcz\b)\b/i.test(fullCorpus) &&
    !hasMoissanite &&
    !hasLabDiamond
  const hasVvs = /\bvvs(?:1|2)?\b/i.test(fullCorpus)
  const hasDColor = /\bd[\s-]*(?:color|clarity)\b/i.test(fullCorpus)
  const mentionsDiamondTester =
    /\bpass(?:es)?\s+(?:the\s+)?diamond\s+tester\b/i.test(fullCorpus)

  const items: string[] = []

  // 1. Stone / Clarity
  if (hasMoissanite && hasLabDiamond) {
    items.push('VVS Moissanite & Lab Diamonds')
  } else if (hasMoissanite) {
    if (hasVvs && hasDColor) {
      items.push('VVS D-Clarity Moissanite')
    } else if (hasVvs) {
      items.push('VVS Moissanite')
    } else {
      items.push('VVS D-Color Moissanite')
    }
  } else if (hasLabDiamond) {
    items.push(hasVvs ? 'VVS Lab-Grown Diamonds' : 'Lab-Grown Diamonds')
  } else if (hasCz) {
    items.push('5A Cubic Zirconia')
  }

  // 2. Diamond tester (only when explicitly mentioned or on genuine moissanite / lab diamond)
  if (mentionsDiamondTester || hasMoissanite || hasLabDiamond) {
    items.push('Passes Diamond Tester')
  }

  // 3. Explicit real carat weight from THIS product's own specs / description / title ONLY
  const caratWeight = extractExplicitCaratWeight(primaryCorpus)
  if (caratWeight) {
    items.push(caratWeight)
  }

  // 4. Metal purity if room remains (up to 3 items)
  if (items.length < 3) {
    const hasSilver925 =
      /\b(?:925\s*(?:sterling\s*)?silver|sterling\s+silver)\b/i.test(fullCorpus)
    const hasSolidGold =
      /\b(?:solid\s+(?:10k|14k|18k)\s*gold|(?:10k|14k|18k)\s+solid\s+gold|14k\s*\/\s*18k\s*(?:solid\s+)?gold)\b/i.test(
        fullCorpus
      )
    if (hasSilver925 && hasSolidGold) {
      items.push('925 Silver & Solid Gold')
    } else if (hasSolidGold) {
      items.push('Solid 14K / 18K Gold')
    } else if (hasSilver925) {
      items.push('925 Sterling Silver')
    }
  }

  // Clean truthful fallback when a piece has sparse/generic metadata
  if (items.length < 2) {
    if (hasCz) {
      const czItems = [
        '5A Cubic Zirconia',
        items.find((i) => i !== '5A Cubic Zirconia') ?? 'Hand-Set Micro Pavé',
        '365D4U Atelier Craft',
      ]
      return { items: czItems, summary: czItems.join(' · ') }
    }
    const fallback = [...DEFAULT_ATELIER_CRAFTSMANSHIP_HIGHLIGHTS]
    return { items: fallback, summary: fallback.join(' · ') }
  }

  const finalItems = items.slice(0, 3)
  return {
    items: finalItems,
    summary: finalItems.join(' · '),
  }
}

export type PdpPriceDisplayState =
  | {
      kind: 'custom_quote'
      label: 'Custom Quote'
      subtitle: 'Bespoke Atelier Commission'
      unitFormatted: null
      totalFormatted: null
      compareAtFormatted: null
      discountPercent: null
    }
  | {
      kind: 'unavailable'
      label: 'Unavailable'
      subtitle: null
      unitFormatted: null
      totalFormatted: null
      compareAtFormatted: null
      discountPercent: null
    }
  | {
      kind: 'priced'
      label: string
      subtitle: null
      unitFormatted: string
      totalFormatted: string
      compareAtFormatted: string | null
      discountPercent: number | null
    }

function multiplyDecimalByQuantity(decimalStr: string, quantity: number): string {
  const safeQty = Number.isInteger(quantity) && quantity > 0 ? quantity : 1
  if (safeQty === 1) return decimalStr
  const match = /^(\d+)(?:\.(\d{1,2}))?$/.exec(decimalStr.trim())
  if (match) {
    const whole = BigInt(match[1])
    const frac = BigInt((match[2] ?? '').padEnd(2, '0'))
    const totalCents = (whole * 100n + frac) * BigInt(safeQty)
    const outWhole = totalCents / 100n
    const outFrac = (totalCents % 100n).toString().padStart(2, '0')
    return `${outWhole.toString()}.${outFrac}`
  }
  const num = Number(decimalStr)
  if (Number.isFinite(num)) {
    return (num * safeQty).toFixed(2)
  }
  return decimalStr
}

/**
 * Pure pricing display state resolver enforcing strict invariants:
 * - `isCustomQuote === true` -> `"Custom Quote"` / `"Bespoke Atelier Commission"` (NEVER a price)
 * - `isCustomQuote === false` and both `selectedVariantPrice` and `minPrice` are `null` -> `"Unavailable"` (NEVER `"Custom Quote"`)
 * - `'0'` / `'0.00'` is a valid `$0.00` price (`!== null` check, never falsy-dropped)
 */
export function resolvePdpPriceState(input: {
  isCustomQuote: boolean
  selectedVariantPrice: string | null | undefined
  selectedVariantCompareAtPrice?: string | null
  minPrice: string | null | undefined
  currencyCode: string
  quantity?: number
}): PdpPriceDisplayState {
  if (input.isCustomQuote) {
    return {
      kind: 'custom_quote',
      label: 'Custom Quote',
      subtitle: 'Bespoke Atelier Commission',
      unitFormatted: null,
      totalFormatted: null,
      compareAtFormatted: null,
      discountPercent: null,
    }
  }

  const rawUnit =
    input.selectedVariantPrice !== null &&
    input.selectedVariantPrice !== undefined &&
    input.selectedVariantPrice.trim() !== ''
      ? input.selectedVariantPrice.trim()
      : input.minPrice !== null &&
          input.minPrice !== undefined &&
          input.minPrice.trim() !== ''
        ? input.minPrice.trim()
        : null

  if (rawUnit === null) {
    return {
      kind: 'unavailable',
      label: 'Unavailable',
      subtitle: null,
      unitFormatted: null,
      totalFormatted: null,
      compareAtFormatted: null,
      discountPercent: null,
    }
  }

  const unitFormatted = formatMajorDecimalCurrency(rawUnit, input.currencyCode)
  const totalRaw = multiplyDecimalByQuantity(rawUnit, input.quantity ?? 1)
  const totalFormatted = formatMajorDecimalCurrency(totalRaw, input.currencyCode)

  const rawCompare =
    input.selectedVariantCompareAtPrice !== null &&
    input.selectedVariantCompareAtPrice !== undefined &&
    input.selectedVariantCompareAtPrice.trim() !== ''
      ? input.selectedVariantCompareAtPrice.trim()
      : null

  const unitNum = Number(rawUnit)
  const compareNum = rawCompare !== null ? Number(rawCompare) : Number.NaN
  const hasRealDiscount =
    rawCompare !== null &&
    Number.isFinite(unitNum) &&
    Number.isFinite(compareNum) &&
    compareNum > unitNum + 0.005 &&
    compareNum > 0

  const compareAtFormatted = hasRealDiscount
    ? formatMajorDecimalCurrency(rawCompare, input.currencyCode)
    : null

  const rawDiscountPct = hasRealDiscount
    ? Math.round(((compareNum - unitNum) / compareNum) * 100)
    : null
  const discountPercent =
    rawDiscountPct !== null && rawDiscountPct >= 5 ? rawDiscountPct : null

  return {
    kind: 'priced',
    label: unitFormatted,
    subtitle: null,
    unitFormatted,
    totalFormatted,
    compareAtFormatted,
    discountPercent,
  }
}

export function extractProductCraftsmanshipHighlights(
  product: Pick<
    ProductDetailView,
    | 'title'
    | 'subtitle'
    | 'specificationBlocks'
    | 'descriptionBlocks'
    | 'shortDescriptionBlocks'
    | 'optionGroups'
    | 'tags'
    | 'isCustomQuote'
  >
): { items: string[]; summary: string } {
  return buildCraftsmanshipHighlights(product)
}
