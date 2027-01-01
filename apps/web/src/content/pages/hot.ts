import { resolveCustomProductPricingDisplay } from '@/lib/custom-product-pricing'
import { normalizeFavoritesCount } from '@/lib/format'
import {
  buildCatalogHref,
  type CategoryNode,
  type ShopBrowseParams,
} from '@/lib/catalog-api'
import type {
  HighCustomPinItem,
  HighCustomPinnedDailyStoryItem,
} from '@/lib/high-custom-pins-api'
import type { CatalogProductCard } from '@/lib/storefront-api'
import {
  computeWaterfallAspectRatio,
  type WaterfallMeasuredRatioLookup,
  type WaterfallMediaDimensions,
} from '@/lib/waterfall-layout'

export type HotStoryCategory =
  | 'Nameplates'
  | 'Initials'
  | 'Vertical'
  | 'Logos'
  | 'Vertical Sets'
  | 'Custom Logos'
  | 'Photo & Charms'
  | 'Studio Live'

export type HotMetalTone = 'Gold' | 'Rose Gold' | 'Silver'

export interface HotStoryVideoItem {
  readonly id: string
  readonly name: string
  readonly shortTitle: string
  readonly category: string
  readonly categoryUrl: string
  readonly tones: readonly string[]
  readonly primaryTone: string
  readonly note?: string
  readonly previewVideoUrl?: string | null
  readonly preview_video_url?: string | null
  readonly videoUrl: string
  readonly video_url?: string | null
  readonly posterUrl: string
  readonly width: number
  readonly height: number
  readonly ratio: number
  readonly durationSec: number
  readonly durationText: string
}

export const HOT_STORY_CATEGORY_URL_MAP: Readonly<Record<HotStoryCategory, string>> = {
  Nameplates: '/product-category/high-custom/pendant',
  Initials: '/product-category/high-custom/pendant',
  Vertical: '/product-category/high-custom/pendant',
  Logos: '/product-category/high-custom/pendant',
  'Vertical Sets': '/product-category/high-custom/pendant',
  'Custom Logos': '/product-category/high-custom/pendant',
  'Photo & Charms': '/product-category/high-custom/pendant',
  'Studio Live': '/product-category/high-custom',
}

/**
 * Curated display order for the flat 53-card Hot video rail on `/product-category/high-custom`.
 * The December 24 releases precede the original curated lineup.
 */
export const HOT_STORY_VIDEO_ORDER: readonly string[] = [
  'hot-40',
  'hot-41',
  'hot-42',
  'hot-43',
  'hot-44',
  'hot-45',
  'hot-46',
  'hot-47',
  'hot-48',
  'hot-49',
  'hot-50',
  'hot-51',
  'hot-52',
  'hot-53',
  'hot-32',
  'hot-38',
  'hot-04',
  'hot-17',
  'hot-02',
  'hot-29',
  'hot-33',
  'hot-36',
  'hot-12',
  'hot-30',
  'hot-01',
  'hot-07',
  'hot-34',
  'hot-37',
  'hot-08',
  'hot-10',
  'hot-06',
  'hot-09',
  'hot-25',
  'hot-31',
  'hot-05',
  'hot-03',
  'hot-13',
  'hot-22',
  'hot-23',
  'hot-19',
  'hot-20',
  'hot-11',
  'hot-35',
  'hot-18',
  'hot-21',
  'hot-39',
  'hot-27',
  'hot-28',
  'hot-14',
  'hot-15',
  'hot-16',
  'hot-24',
  'hot-26',
] as const

export const HOT_VIDEOS: readonly HotStoryVideoItem[] = [
  {
    "id": "hot-01",
    "name": "Thick 3D Iced 'X' Initial",
    "shortTitle": "3D Iced 'X' Initial",
    "category": "Initials",
    "categoryUrl": "/product-category/high-custom/pendant",
    "tones": [
      "Gold"
    ],
    "primaryTone": "Gold",
    "note": "Heavy 3D block initial on iced Cuban chain",
    "videoUrl": "https://img.3654u.top/c365/site-assets/hot/v1/hot-01.mp4",
    "posterUrl": "https://img.3654u.top/c365/site-assets/hot/v1/hot-01.webp",
    "width": 720,
    "height": 1280,
    "ratio": 0.563,
    "durationSec": 13.84,
    "durationText": "0:14"
  },
  {
    "id": "hot-02",
    "name": "Crystal Script Heart Set",
    "shortTitle": "Crystal Heart Script",
    "category": "Nameplates",
    "categoryUrl": "/product-category/high-custom/pendant",
    "tones": [
      "Silver"
    ],
    "primaryTone": "Silver",
    "note": "925 silver & moissanite script nameplate set",
    "videoUrl": "https://img.3654u.top/c365/site-assets/hot/v1/hot-02.mp4",
    "posterUrl": "https://img.3654u.top/c365/site-assets/hot/v1/hot-02.webp",
    "width": 720,
    "height": 1280,
    "ratio": 0.563,
    "durationSec": 19.85,
    "durationText": "0:20"
  },
  {
    "id": "hot-03",
    "name": "Stacked Crown 'BR' Logo",
    "shortTitle": "Crown 'BR' Logo",
    "category": "Custom Logos",
    "categoryUrl": "/product-category/high-custom/pendant",
    "tones": [
      "Rose Gold"
    ],
    "primaryTone": "Rose Gold",
    "note": "Two-tone iced block logo with crown bail",
    "videoUrl": "https://img.3654u.top/c365/site-assets/hot/v1/hot-03.mp4",
    "posterUrl": "https://img.3654u.top/c365/site-assets/hot/v1/hot-03.webp",
    "width": 720,
    "height": 1280,
    "ratio": 0.563,
    "durationSec": 16.07,
    "durationText": "0:16"
  },
  {
    "id": "hot-04",
    "name": "360° Iced Script Nameplate",
    "shortTitle": "360° Iced Script",
    "category": "Nameplates",
    "categoryUrl": "/product-category/high-custom/pendant",
    "tones": [
      "Rose Gold"
    ],
    "primaryTone": "Rose Gold",
    "note": "Full 360-degree pavé script paired with Cuban link",
    "videoUrl": "https://img.3654u.top/c365/site-assets/hot/v1/hot-04.mp4",
    "posterUrl": "https://img.3654u.top/c365/site-assets/hot/v1/hot-04.webp",
    "width": 720,
    "height": 1280,
    "ratio": 0.563,
    "durationSec": 21.62,
    "durationText": "0:22"
  },
  {
    "id": "hot-05",
    "name": "Iced Cartoon Character Logo",
    "shortTitle": "Cartoon Custom Logo",
    "category": "Custom Logos",
    "categoryUrl": "/product-category/high-custom/pendant",
    "tones": [
      "Silver"
    ],
    "primaryTone": "Silver",
    "note": "Custom multi-enamel & iced character pendant",
    "videoUrl": "https://img.3654u.top/c365/site-assets/hot/v1/hot-05.mp4",
    "posterUrl": "https://img.3654u.top/c365/site-assets/hot/v1/hot-05.webp",
    "width": 720,
    "height": 1280,
    "ratio": 0.563,
    "durationSec": 49.32,
    "durationText": "0:49"
  },
  {
    "id": "hot-06",
    "name": "Vertical 3-Letter Charm Sets",
    "shortTitle": "Vertical 3-Letter",
    "category": "Vertical Sets",
    "categoryUrl": "/product-category/high-custom/pendant",
    "tones": [
      "Gold",
      "Rose Gold",
      "Silver"
    ],
    "primaryTone": "Multi-Tone",
    "note": "2.7-inch vertical letter charms with rope chain",
    "videoUrl": "https://img.3654u.top/c365/site-assets/hot/v1/hot-06.mp4",
    "posterUrl": "https://img.3654u.top/c365/site-assets/hot/v1/hot-06.webp",
    "width": 720,
    "height": 1280,
    "ratio": 0.563,
    "durationSec": 16.48,
    "durationText": "0:16"
  },
  {
    "id": "hot-07",
    "name": "Multi-Letter 'JD' Initials",
    "shortTitle": "Block 'JD' Initials",
    "category": "Initials",
    "categoryUrl": "/product-category/high-custom/pendant",
    "tones": [
      "Silver"
    ],
    "primaryTone": "Silver",
    "note": "Bold block initials customizable with any letters",
    "videoUrl": "https://img.3654u.top/c365/site-assets/hot/v1/hot-07.mp4",
    "posterUrl": "https://img.3654u.top/c365/site-assets/hot/v1/hot-07.webp",
    "width": 720,
    "height": 1280,
    "ratio": 0.563,
    "durationSec": 11.38,
    "durationText": "0:11"
  },
  {
    "id": "hot-08",
    "name": "Flame & Crown Initial",
    "shortTitle": "Flame Crown Initial",
    "category": "Initials",
    "categoryUrl": "/product-category/high-custom/pendant",
    "tones": [
      "Rose Gold"
    ],
    "primaryTone": "Rose Gold",
    "note": "Detailed flame-sculpted custom initial pendant",
    "videoUrl": "https://img.3654u.top/c365/site-assets/hot/v1/hot-08.mp4",
    "posterUrl": "https://img.3654u.top/c365/site-assets/hot/v1/hot-08.webp",
    "width": 720,
    "height": 1280,
    "ratio": 0.563,
    "durationSec": 13.81,
    "durationText": "0:14"
  },
  {
    "id": "hot-09",
    "name": "Serpent Wrap Vertical Set",
    "shortTitle": "Serpent Vertical Set",
    "category": "Vertical Sets",
    "categoryUrl": "/product-category/high-custom/pendant",
    "tones": [
      "Rose Gold"
    ],
    "primaryTone": "Rose Gold",
    "note": "Left or right serpent-accent vertical letter set",
    "videoUrl": "https://img.3654u.top/c365/site-assets/hot/v1/hot-09.mp4",
    "posterUrl": "https://img.3654u.top/c365/site-assets/hot/v1/hot-09.webp",
    "width": 720,
    "height": 1280,
    "ratio": 0.563,
    "durationSec": 14.22,
    "durationText": "0:14"
  },
  {
    "id": "hot-10",
    "name": "Fancy Dual-Initial Sets",
    "shortTitle": "Dual-Initial Sets",
    "category": "Initials",
    "categoryUrl": "/product-category/high-custom/pendant",
    "tones": [
      "Gold",
      "Rose Gold"
    ],
    "primaryTone": "Multi-Tone",
    "note": "Bold double-letter sets in yellow or rose finish",
    "videoUrl": "https://img.3654u.top/c365/site-assets/hot/v1/hot-10.mp4",
    "posterUrl": "https://img.3654u.top/c365/site-assets/hot/v1/hot-10.webp",
    "width": 720,
    "height": 1280,
    "ratio": 0.563,
    "durationSec": 17,
    "durationText": "0:17"
  },
  {
    "id": "hot-11",
    "name": "Custom Logo Charm Bracelets",
    "shortTitle": "Logo Charm Bracelets",
    "category": "Photo & Charms",
    "categoryUrl": "/product-category/high-custom/pendant",
    "tones": [
      "Gold"
    ],
    "primaryTone": "Gold",
    "note": "Infinity or Cuban bracelets with 4–5 custom charms",
    "videoUrl": "https://img.3654u.top/c365/site-assets/hot/v1/hot-11.mp4",
    "posterUrl": "https://img.3654u.top/c365/site-assets/hot/v1/hot-11.webp",
    "width": 720,
    "height": 1280,
    "ratio": 0.563,
    "durationSec": 15.85,
    "durationText": "0:16"
  },
  {
    "id": "hot-12",
    "name": "Extra-Thick Bubble Script",
    "shortTitle": "Thick Bubble Script",
    "category": "Nameplates",
    "categoryUrl": "/product-category/high-custom/pendant",
    "tones": [
      "Rose Gold"
    ],
    "primaryTone": "Rose Gold",
    "note": "Heavyweight domed bubble lettering with iced bail",
    "videoUrl": "https://img.3654u.top/c365/site-assets/hot/v1/hot-12.mp4",
    "posterUrl": "https://img.3654u.top/c365/site-assets/hot/v1/hot-12.webp",
    "width": 720,
    "height": 1280,
    "ratio": 0.563,
    "durationSec": 34.48,
    "durationText": "0:34"
  },
  {
    "id": "hot-13",
    "name": "Baguette Emblem Dog Tags",
    "shortTitle": "Baguette Dog Tags",
    "category": "Custom Logos",
    "categoryUrl": "/product-category/high-custom/pendant",
    "tones": [
      "Silver",
      "Rose Gold"
    ],
    "primaryTone": "Multi-Tone",
    "note": "Baguette-framed custom plate pendants with free rope",
    "videoUrl": "https://img.3654u.top/c365/site-assets/hot/v1/hot-13.mp4",
    "posterUrl": "https://img.3654u.top/c365/site-assets/hot/v1/hot-13.webp",
    "width": 720,
    "height": 1280,
    "ratio": 0.563,
    "durationSec": 16.67,
    "durationText": "0:17"
  },
  {
    "id": "hot-14",
    "name": "Iced Number '26' + Infinity",
    "shortTitle": "Number '26' Infinity",
    "category": "Initials",
    "categoryUrl": "/product-category/high-custom/pendant",
    "tones": [
      "Rose Gold"
    ],
    "primaryTone": "Rose Gold",
    "note": "Custom jersey number pendant on infinity chain",
    "videoUrl": "https://img.3654u.top/c365/site-assets/hot/v1/hot-14.mp4",
    "posterUrl": "https://img.3654u.top/c365/site-assets/hot/v1/hot-14.webp",
    "width": 720,
    "height": 1280,
    "ratio": 0.563,
    "durationSec": 14.37,
    "durationText": "0:14"
  },
  {
    "id": "hot-15",
    "name": "Mix-Cut Iced Nameplate Set",
    "shortTitle": "Mix-Cut Nameplate",
    "category": "Nameplates",
    "categoryUrl": "/product-category/high-custom/pendant",
    "tones": [
      "Silver"
    ],
    "primaryTone": "Silver",
    "note": "Center mix-cut diamond effect custom name set",
    "videoUrl": "https://img.3654u.top/c365/site-assets/hot/v1/hot-15.mp4",
    "posterUrl": "https://img.3654u.top/c365/site-assets/hot/v1/hot-15.webp",
    "width": 720,
    "height": 1280,
    "ratio": 0.563,
    "durationSec": 12.67,
    "durationText": "0:13"
  },
  {
    "id": "hot-16",
    "name": "Butterfly Accent Nameplate",
    "shortTitle": "Butterfly Nameplate",
    "category": "Nameplates",
    "categoryUrl": "/product-category/high-custom/pendant",
    "tones": [
      "Rose Gold"
    ],
    "primaryTone": "Rose Gold",
    "note": "Custom block name framed with pavé butterflies",
    "videoUrl": "https://img.3654u.top/c365/site-assets/hot/v1/hot-16.mp4",
    "posterUrl": "https://img.3654u.top/c365/site-assets/hot/v1/hot-16.webp",
    "width": 720,
    "height": 1280,
    "ratio": 0.563,
    "durationSec": 13.86,
    "durationText": "0:14"
  },
  {
    "id": "hot-17",
    "name": "Iced Script & Cuban Set",
    "shortTitle": "Script & Cuban Set",
    "category": "Nameplates",
    "categoryUrl": "/product-category/high-custom/pendant",
    "tones": [
      "Rose Gold"
    ],
    "primaryTone": "Rose Gold",
    "note": "Signature script nameplate matched with iced Cuban",
    "videoUrl": "https://img.3654u.top/c365/site-assets/hot/v1/hot-17.mp4",
    "posterUrl": "https://img.3654u.top/c365/site-assets/hot/v1/hot-17.webp",
    "width": 720,
    "height": 1280,
    "ratio": 0.563,
    "durationSec": 15.21,
    "durationText": "0:15"
  },
  {
    "id": "hot-18",
    "name": "V2 Upgraded 3D Initials",
    "shortTitle": "V2 3D Initials",
    "category": "Initials",
    "categoryUrl": "/product-category/high-custom/pendant",
    "tones": [
      "Rose Gold",
      "Gold"
    ],
    "primaryTone": "Multi-Tone",
    "note": "New V2 sculptural depth upgrade at no extra cost",
    "videoUrl": "https://img.3654u.top/c365/site-assets/hot/v1/hot-18.mp4",
    "posterUrl": "https://img.3654u.top/c365/site-assets/hot/v1/hot-18.webp",
    "width": 720,
    "height": 1280,
    "ratio": 0.563,
    "durationSec": 10.68,
    "durationText": "0:11"
  },
  {
    "id": "hot-19",
    "name": "Angel Wing Photo Memory Set",
    "shortTitle": "Angel Wing Memory",
    "category": "Photo & Charms",
    "categoryUrl": "/product-category/high-custom/pendant",
    "tones": [
      "Gold"
    ],
    "primaryTone": "Gold",
    "note": "Custom picture medallions to keep memories close",
    "videoUrl": "https://img.3654u.top/c365/site-assets/hot/v1/hot-19.mp4",
    "posterUrl": "https://img.3654u.top/c365/site-assets/hot/v1/hot-19.webp",
    "width": 720,
    "height": 1280,
    "ratio": 0.563,
    "durationSec": 15.95,
    "durationText": "0:16"
  },
  {
    "id": "hot-20",
    "name": "City Bridge Scape Medallion",
    "shortTitle": "Cityscape Medallion",
    "category": "Photo & Charms",
    "categoryUrl": "/product-category/high-custom/pendant",
    "tones": [
      "Gold"
    ],
    "primaryTone": "Gold",
    "note": "Custom hometown skyline medallion on Cuban chain",
    "videoUrl": "https://img.3654u.top/c365/site-assets/hot/v1/hot-20.mp4",
    "posterUrl": "https://img.3654u.top/c365/site-assets/hot/v1/hot-20.webp",
    "width": 720,
    "height": 1280,
    "ratio": 0.563,
    "durationSec": 15.07,
    "durationText": "0:15"
  },
  {
    "id": "hot-21",
    "name": "Upgraded Two-Letter Logos",
    "shortTitle": "Two-Letter Logos",
    "category": "Initials",
    "categoryUrl": "/product-category/high-custom/pendant",
    "tones": [
      "Gold",
      "Rose Gold"
    ],
    "primaryTone": "Multi-Tone",
    "note": "Sharp bevel-edge custom two-letter logo pieces",
    "videoUrl": "https://img.3654u.top/c365/site-assets/hot/v1/hot-21.mp4",
    "posterUrl": "https://img.3654u.top/c365/site-assets/hot/v1/hot-21.webp",
    "width": 720,
    "height": 1280,
    "ratio": 0.563,
    "durationSec": 11.88,
    "durationText": "0:12"
  },
  {
    "id": "hot-22",
    "name": "Crown Script Emblem Pendant",
    "shortTitle": "Crown Script Emblem",
    "category": "Custom Logos",
    "categoryUrl": "/product-category/high-custom/pendant",
    "tones": [
      "Gold"
    ],
    "primaryTone": "Gold",
    "note": "Custom international lettering topped with iced crown",
    "videoUrl": "https://img.3654u.top/c365/site-assets/hot/v1/hot-22.mp4",
    "posterUrl": "https://img.3654u.top/c365/site-assets/hot/v1/hot-22.webp",
    "width": 720,
    "height": 1280,
    "ratio": 0.563,
    "durationSec": 14.03,
    "durationText": "0:14"
  },
  {
    "id": "hot-23",
    "name": "Iced Cross & Crest Duo",
    "shortTitle": "Cross & Crest Duo",
    "category": "Custom Logos",
    "categoryUrl": "/product-category/high-custom/pendant",
    "tones": [
      "Silver"
    ],
    "primaryTone": "Silver",
    "note": "2-inch iced baguette cross and crest tag with rope",
    "videoUrl": "https://img.3654u.top/c365/site-assets/hot/v1/hot-23.mp4",
    "posterUrl": "https://img.3654u.top/c365/site-assets/hot/v1/hot-23.webp",
    "width": 720,
    "height": 1280,
    "ratio": 0.563,
    "durationSec": 14.37,
    "durationText": "0:14"
  },
  {
    "id": "hot-24",
    "name": "Signature Mini Script Trio",
    "shortTitle": "Mini Script Trio",
    "category": "Nameplates",
    "categoryUrl": "/product-category/high-custom/pendant",
    "tones": [
      "Gold",
      "Rose Gold",
      "Silver"
    ],
    "primaryTone": "Multi-Tone",
    "note": "Everyday iced cursive nameplates with rope chain",
    "videoUrl": "https://img.3654u.top/c365/site-assets/hot/v1/hot-24.mp4",
    "posterUrl": "https://img.3654u.top/c365/site-assets/hot/v1/hot-24.webp",
    "width": 720,
    "height": 1280,
    "ratio": 0.563,
    "durationSec": 15.44,
    "durationText": "0:15"
  },
  {
    "id": "hot-25",
    "name": "Stacked Vertical Size Guide",
    "shortTitle": "Vertical Size Guide",
    "category": "Vertical Sets",
    "categoryUrl": "/product-category/high-custom/pendant",
    "tones": [
      "Rose Gold"
    ],
    "primaryTone": "Rose Gold",
    "note": "Compare 2.7\", 3.4\", and 4.2\" vertical name stacks",
    "videoUrl": "https://img.3654u.top/c365/site-assets/hot/v1/hot-25.mp4",
    "posterUrl": "https://img.3654u.top/c365/site-assets/hot/v1/hot-25.webp",
    "width": 720,
    "height": 1280,
    "ratio": 0.563,
    "durationSec": 10.5,
    "durationText": "0:11"
  },
  {
    "id": "hot-26",
    "name": "Classic Script Name Trio",
    "shortTitle": "Classic Script Trio",
    "category": "Nameplates",
    "categoryUrl": "/product-category/high-custom/pendant",
    "tones": [
      "Gold",
      "Rose Gold",
      "Silver"
    ],
    "primaryTone": "Multi-Tone",
    "note": "Sleek custom name pendants ready for layering",
    "videoUrl": "https://img.3654u.top/c365/site-assets/hot/v1/hot-26.mp4",
    "posterUrl": "https://img.3654u.top/c365/site-assets/hot/v1/hot-26.webp",
    "width": 720,
    "height": 1280,
    "ratio": 0.563,
    "durationSec": 21.94,
    "durationText": "0:22"
  },
  {
    "id": "hot-27",
    "name": "Studio Guide: Rope vs Cuban",
    "shortTitle": "Rope vs Cuban Guide",
    "category": "Studio Live",
    "categoryUrl": "/product-category/high-custom",
    "tones": [
      "Gold"
    ],
    "primaryTone": "Gold",
    "note": "Live studio breakdown comparing rope and Cuban pairings",
    "videoUrl": "https://img.3654u.top/c365/site-assets/hot/v1/hot-27.mp4",
    "posterUrl": "https://img.3654u.top/c365/site-assets/hot/v1/hot-27.webp",
    "width": 540,
    "height": 960,
    "ratio": 0.563,
    "durationSec": 18.73,
    "durationText": "0:19"
  },
  {
    "id": "hot-28",
    "name": "Studio Table: Fancy-Cut Live",
    "shortTitle": "Fancy-Cut Studio Live",
    "category": "Studio Live",
    "categoryUrl": "/product-category/high-custom",
    "tones": [
      "Gold",
      "Rose Gold",
      "Silver"
    ],
    "primaryTone": "Multi-Tone",
    "note": "Full studio showcase of fancy-cut custom medallions",
    "videoUrl": "https://img.3654u.top/c365/site-assets/hot/v1/hot-28.mp4",
    "posterUrl": "https://img.3654u.top/c365/site-assets/hot/v1/hot-28.webp",
    "width": 720,
    "height": 1110,
    "ratio": 0.649,
    "durationSec": 85.8,
    "durationText": "1:26"
  },
  {
    "id": "hot-29",
    "name": "5–6 Letter Name + Free Cross",
    "shortTitle": "Name + Free Cross",
    "category": "Nameplates",
    "categoryUrl": "/product-category/high-custom/pendant",
    "tones": [
      "Gold"
    ],
    "primaryTone": "Gold",
    "note": "Custom 5–6 letter pendant bundled with rope & cross",
    "videoUrl": "https://img.3654u.top/c365/site-assets/hot/v1/hot-29.mp4",
    "posterUrl": "https://img.3654u.top/c365/site-assets/hot/v1/hot-29.webp",
    "width": 720,
    "height": 1280,
    "ratio": 0.563,
    "durationSec": 15.18,
    "durationText": "0:15"
  },
  {
    "id": "hot-30",
    "name": "Dual Bubble Name Sets",
    "shortTitle": "Dual Bubble Names",
    "category": "Nameplates",
    "categoryUrl": "/product-category/high-custom/pendant",
    "tones": [
      "Rose Gold",
      "Silver"
    ],
    "primaryTone": "Multi-Tone",
    "note": "Two-tone iced bubble lettering in 10+ font styles",
    "videoUrl": "https://img.3654u.top/c365/site-assets/hot/v1/hot-30.mp4",
    "posterUrl": "https://img.3654u.top/c365/site-assets/hot/v1/hot-30.webp",
    "width": 720,
    "height": 1280,
    "ratio": 0.563,
    "durationSec": 23.4,
    "durationText": "0:23"
  },
  {
    "id": "hot-31",
    "name": "Vertical Initial Trio Sets",
    "shortTitle": "Vertical Initial Trio",
    "category": "Vertical Sets",
    "categoryUrl": "/product-category/high-custom/pendant",
    "tones": [
      "Gold",
      "Rose Gold",
      "Silver"
    ],
    "primaryTone": "Multi-Tone",
    "note": "Stacked vertical initials in gold, rose, and silver",
    "videoUrl": "https://img.3654u.top/c365/site-assets/hot/v1/hot-31.mp4",
    "posterUrl": "https://img.3654u.top/c365/site-assets/hot/v1/hot-31.webp",
    "width": 720,
    "height": 1280,
    "ratio": 0.563,
    "durationSec": 22.41,
    "durationText": "0:22"
  },
  {
    "id": "hot-32",
    "name": "2027 Drop: Emerald-Top 'VEGA'",
    "shortTitle": "2027 'VEGA' Drop",
    "category": "Nameplates",
    "categoryUrl": "/product-category/high-custom/pendant",
    "tones": [
      "Silver",
      "Rose Gold"
    ],
    "primaryTone": "Multi-Tone",
    "note": "Extra-thick 2027 drop with emerald-cut top bail",
    "videoUrl": "https://img.3654u.top/c365/site-assets/hot/v1/hot-32.mp4",
    "posterUrl": "https://img.3654u.top/c365/site-assets/hot/v1/hot-32.webp",
    "width": 720,
    "height": 1280,
    "ratio": 0.563,
    "durationSec": 14.37,
    "durationText": "0:14"
  },
  {
    "id": "hot-33",
    "name": "3-Inch Iced Script 'Kenny'",
    "shortTitle": "3\" Iced Script",
    "category": "Nameplates",
    "categoryUrl": "/product-category/high-custom/pendant",
    "tones": [
      "Rose Gold"
    ],
    "primaryTone": "Rose Gold",
    "note": "Statement 3-inch script pendant with free rope chain",
    "videoUrl": "https://img.3654u.top/c365/site-assets/hot/v1/hot-33.mp4",
    "posterUrl": "https://img.3654u.top/c365/site-assets/hot/v1/hot-33.webp",
    "width": 720,
    "height": 1280,
    "ratio": 0.563,
    "durationSec": 11.12,
    "durationText": "0:11"
  },
  {
    "id": "hot-34",
    "name": "Winged Iced Initial 'F'",
    "shortTitle": "Winged Initial 'F'",
    "category": "Initials",
    "categoryUrl": "/product-category/high-custom/pendant",
    "tones": [
      "Rose Gold"
    ],
    "primaryTone": "Rose Gold",
    "note": "Sculpted angel-wing initial with full pavé setting",
    "videoUrl": "https://img.3654u.top/c365/site-assets/hot/v1/hot-34.mp4",
    "posterUrl": "https://img.3654u.top/c365/site-assets/hot/v1/hot-34.webp",
    "width": 720,
    "height": 1280,
    "ratio": 0.563,
    "durationSec": 17.27,
    "durationText": "0:17"
  },
  {
    "id": "hot-35",
    "name": "Design-to-Real 'BABY' Block",
    "shortTitle": "'BABY' Block CAD",
    "category": "Nameplates",
    "categoryUrl": "/product-category/high-custom/pendant",
    "tones": [
      "Gold"
    ],
    "primaryTone": "Gold",
    "note": "From 3D CAD concept to finished iced block piece",
    "videoUrl": "https://img.3654u.top/c365/site-assets/hot/v1/hot-35.mp4",
    "posterUrl": "https://img.3654u.top/c365/site-assets/hot/v1/hot-35.webp",
    "width": 720,
    "height": 1280,
    "ratio": 0.563,
    "durationSec": 17.85,
    "durationText": "0:18"
  },
  {
    "id": "hot-36",
    "name": "Heavy Iced Cursive 'Cyle'",
    "shortTitle": "Heavy Iced Cursive",
    "category": "Nameplates",
    "categoryUrl": "/product-category/high-custom/pendant",
    "tones": [
      "Silver"
    ],
    "primaryTone": "Silver",
    "note": "Deep-set heavyweight cursive script in white finish",
    "videoUrl": "https://img.3654u.top/c365/site-assets/hot/v1/hot-36.mp4",
    "posterUrl": "https://img.3654u.top/c365/site-assets/hot/v1/hot-36.webp",
    "width": 720,
    "height": 1280,
    "ratio": 0.563,
    "durationSec": 22.62,
    "durationText": "0:23"
  },
  {
    "id": "hot-37",
    "name": "Classic Double Initial 'TW'",
    "shortTitle": "Double Initial 'TW'",
    "category": "Initials",
    "categoryUrl": "/product-category/high-custom/pendant",
    "tones": [
      "Rose Gold"
    ],
    "primaryTone": "Rose Gold",
    "note": "Timeless interlocked double initial pendant",
    "videoUrl": "https://img.3654u.top/c365/site-assets/hot/v1/hot-37.mp4",
    "posterUrl": "https://img.3654u.top/c365/site-assets/hot/v1/hot-37.webp",
    "width": 720,
    "height": 1280,
    "ratio": 0.563,
    "durationSec": 17.88,
    "durationText": "0:18"
  },
  {
    "id": "hot-38",
    "name": "2027 Bubble Script 'Wop'",
    "shortTitle": "Bubble Script 'Wop'",
    "category": "Nameplates",
    "categoryUrl": "/product-category/high-custom/pendant",
    "tones": [
      "Rose Gold"
    ],
    "primaryTone": "Rose Gold",
    "note": "Upgraded 2027 domed bubble script with icy shine",
    "videoUrl": "https://img.3654u.top/c365/site-assets/hot/v1/hot-38.mp4",
    "posterUrl": "https://img.3654u.top/c365/site-assets/hot/v1/hot-38.webp",
    "width": 720,
    "height": 1280,
    "ratio": 0.563,
    "durationSec": 15.67,
    "durationText": "0:16"
  },
  {
    "id": "hot-39",
    "name": "Two-Tone 3-Letter Initials",
    "shortTitle": "Two-Tone Initials",
    "category": "Initials",
    "categoryUrl": "/product-category/high-custom/pendant",
    "tones": [
      "Gold"
    ],
    "primaryTone": "Gold",
    "note": "Custom 2–3 letter pendants with multi-color stone inlays",
    "videoUrl": "https://img.3654u.top/c365/site-assets/hot/v1/hot-39.mp4",
    "posterUrl": "https://img.3654u.top/c365/site-assets/hot/v1/hot-39.webp",
    "width": 720,
    "height": 1280,
    "ratio": 0.563,
    "durationSec": 10.73,
    "durationText": "0:11"
  },
  {
    "id": "hot-40",
    "name": "The Hottest Snake-Wrap 'COBRA' Set",
    "shortTitle": "Hottest Snake 'COBRA'",
    "category": "Vertical",
    "categoryUrl": "/product-category/high-custom/pendant",
    "tones": [
      "Silver",
      "Rose Gold"
    ],
    "primaryTone": "Two-Tone",
    "note": "Vertical iced COBRA pendant wrapped in rose-gold diamond snake on Cuban chain",
    "videoUrl": "https://img.3654u.top/c365/site-assets/hot/v1/hot-40.mp4",
    "posterUrl": "https://img.3654u.top/c365/site-assets/hot/v1/hot-40.webp",
    "width": 720,
    "height": 1280,
    "ratio": 0.562,
    "durationSec": 16.28,
    "durationText": "0:16"
  },
  {
    "id": "hot-41",
    "name": "3D Layered 'SS' Iced Cuban Pendant",
    "shortTitle": "3D Layered 'SS' Pendant",
    "category": "Initials",
    "categoryUrl": "/product-category/high-custom/pendant",
    "tones": [
      "Gold",
      "Silver"
    ],
    "primaryTone": "Two-Tone",
    "note": "3D layered custom SS initial pendant from CAD to finished iced piece",
    "videoUrl": "https://img.3654u.top/c365/site-assets/hot/v1/hot-41.mp4",
    "posterUrl": "https://img.3654u.top/c365/site-assets/hot/v1/hot-41.webp",
    "width": 720,
    "height": 1280,
    "ratio": 0.562,
    "durationSec": 18.81,
    "durationText": "0:19"
  },
  {
    "id": "hot-42",
    "name": "Custom Script Nameplate Sets From $400",
    "shortTitle": "Script Sets From $400",
    "category": "Nameplates",
    "categoryUrl": "/product-category/high-custom/pendant",
    "tones": [
      "Gold",
      "Rose Gold",
      "Silver"
    ],
    "primaryTone": "Multi-Tone",
    "note": "Custom script nameplate sets starting from $400 in gold, rose gold & silver",
    "videoUrl": "https://img.3654u.top/c365/site-assets/hot/v1/hot-42.mp4",
    "posterUrl": "https://img.3654u.top/c365/site-assets/hot/v1/hot-42.webp",
    "width": 720,
    "height": 1280,
    "ratio": 0.562,
    "durationSec": 15.83,
    "durationText": "0:16"
  },
  {
    "id": "hot-43",
    "name": "3-Inch 5–6 Letter 'SWERV' Custom ($590)",
    "shortTitle": "3\" 'SWERV' $590 Custom",
    "category": "Nameplates",
    "categoryUrl": "/product-category/high-custom/pendant",
    "tones": [
      "Silver",
      "Rose Gold"
    ],
    "primaryTone": "Two-Tone",
    "note": "3-inch 5–6 letter custom two-tone iced nameplate set at $590",
    "videoUrl": "https://img.3654u.top/c365/site-assets/hot/v1/hot-43.mp4",
    "posterUrl": "https://img.3654u.top/c365/site-assets/hot/v1/hot-43.webp",
    "width": 720,
    "height": 1280,
    "ratio": 0.562,
    "durationSec": 15.11,
    "durationText": "0:15"
  },
  {
    "id": "hot-44",
    "name": "AI Design to Final Piece – 'J$D' Pendant",
    "shortTitle": "AI to Reality 'J$D'",
    "category": "Logos",
    "categoryUrl": "/product-category/high-custom/pendant",
    "tones": [
      "Silver",
      "Rose Gold"
    ],
    "primaryTone": "Multi-Tone",
    "note": "Custom J$D emblem turned from AI concept directly into iced final piece",
    "videoUrl": "https://img.3654u.top/c365/site-assets/hot/v1/hot-44.mp4",
    "posterUrl": "https://img.3654u.top/c365/site-assets/hot/v1/hot-44.webp",
    "width": 720,
    "height": 1280,
    "ratio": 0.562,
    "durationSec": 14.37,
    "durationText": "0:14"
  },
  {
    "id": "hot-45",
    "name": "Any 2-Letter Custom Sets From $4XX",
    "shortTitle": "Any 2 Letters From $4XX",
    "category": "Initials",
    "categoryUrl": "/product-category/high-custom/pendant",
    "tones": [
      "Silver",
      "Rose Gold",
      "Gold"
    ],
    "primaryTone": "Multi-Tone",
    "note": "Any 2-letter iced custom pendants on Cuban chains starting from $4XX",
    "videoUrl": "https://img.3654u.top/c365/site-assets/hot/v1/hot-45.mp4",
    "posterUrl": "https://img.3654u.top/c365/site-assets/hot/v1/hot-45.webp",
    "width": 720,
    "height": 1280,
    "ratio": 0.562,
    "durationSec": 14.88,
    "durationText": "0:15"
  },
  {
    "id": "hot-46",
    "name": "2.5-Inch Butterfly Heart 'LEAH' ($5XX)",
    "shortTitle": "2.5\" Butterfly 'LEAH'",
    "category": "Nameplates",
    "categoryUrl": "/product-category/high-custom/pendant",
    "tones": [
      "Rose Gold",
      "Silver"
    ],
    "primaryTone": "Two-Tone",
    "note": "2.5-inch butterfly accented rose-gold & diamond heart-bail nameplate",
    "videoUrl": "https://img.3654u.top/c365/site-assets/hot/v1/hot-46.mp4",
    "posterUrl": "https://img.3654u.top/c365/site-assets/hot/v1/hot-46.webp",
    "width": 720,
    "height": 1280,
    "ratio": 0.562,
    "durationSec": 15.97,
    "durationText": "0:16"
  },
  {
    "id": "hot-47",
    "name": "Vertical 'GVPC' Pendant + $399 Cuban",
    "shortTitle": "Vertical 'GVPC' + Cuban",
    "category": "Vertical",
    "categoryUrl": "/product-category/high-custom/pendant",
    "tones": [
      "Gold",
      "Silver"
    ],
    "primaryTone": "Two-Tone",
    "note": "4-letter vertical iced pendant paired with $399 Cuban chain",
    "videoUrl": "https://img.3654u.top/c365/site-assets/hot/v1/hot-47.mp4",
    "posterUrl": "https://img.3654u.top/c365/site-assets/hot/v1/hot-47.webp",
    "width": 720,
    "height": 1280,
    "ratio": 0.562,
    "durationSec": 15.49,
    "durationText": "0:15"
  },
  {
    "id": "hot-48",
    "name": "Custom Special-Design 'TS' Set From $6XX",
    "shortTitle": "Iced Gothic 'TS' ($6XX)",
    "category": "Initials",
    "categoryUrl": "/product-category/high-custom/pendant",
    "tones": [
      "Rose Gold",
      "Silver"
    ],
    "primaryTone": "Two-Tone",
    "note": "All-iced rose-gold & silver Gothic two-letter custom pendant set from $6XX",
    "videoUrl": "https://img.3654u.top/c365/site-assets/hot/v1/hot-48.mp4",
    "posterUrl": "https://img.3654u.top/c365/site-assets/hot/v1/hot-48.webp",
    "width": 720,
    "height": 1280,
    "ratio": 0.562,
    "durationSec": 16.74,
    "durationText": "0:17"
  },
  {
    "id": "hot-49",
    "name": "Gothic Cross-Accent 'BY' + Free Rope",
    "shortTitle": "Cross-Cut 'BY' + Rope",
    "category": "Initials",
    "categoryUrl": "/product-category/high-custom/pendant",
    "tones": [
      "Rose Gold",
      "Silver"
    ],
    "primaryTone": "Two-Tone",
    "note": "Two-tone Gothic cross-cut double initial with free rope chain",
    "videoUrl": "https://img.3654u.top/c365/site-assets/hot/v1/hot-49.mp4",
    "posterUrl": "https://img.3654u.top/c365/site-assets/hot/v1/hot-49.webp",
    "width": 720,
    "height": 1280,
    "ratio": 0.562,
    "durationSec": 22.94,
    "durationText": "0:23"
  },
  {
    "id": "hot-50",
    "name": "For Him & For Her Custom Iced Pendants",
    "shortTitle": "For Him & For Her Ice",
    "category": "Nameplates",
    "categoryUrl": "/product-category/high-custom/pendant",
    "tones": [
      "Silver",
      "Rose Gold"
    ],
    "primaryTone": "Multi-Tone",
    "note": "Holiday custom couple pendant picks for him and for her",
    "videoUrl": "https://img.3654u.top/c365/site-assets/hot/v1/hot-50.mp4",
    "posterUrl": "https://img.3654u.top/c365/site-assets/hot/v1/hot-50.webp",
    "width": 720,
    "height": 1280,
    "ratio": 0.562,
    "durationSec": 13.49,
    "durationText": "0:13"
  },
  {
    "id": "hot-51",
    "name": "More Ice, More Choices – Sets From $4XX",
    "shortTitle": "More Ice Sets From $4XX",
    "category": "Nameplates",
    "categoryUrl": "/product-category/high-custom/pendant",
    "tones": [
      "Silver",
      "Gold",
      "Rose Gold"
    ],
    "primaryTone": "Multi-Tone",
    "note": "Studio host showcase of ready-to-customize iced Cuban sets from $4XX",
    "videoUrl": "https://img.3654u.top/c365/site-assets/hot/v1/hot-51.mp4",
    "posterUrl": "https://img.3654u.top/c365/site-assets/hot/v1/hot-51.webp",
    "width": 720,
    "height": 1280,
    "ratio": 0.562,
    "durationSec": 21.31,
    "durationText": "0:21"
  },
  {
    "id": "hot-52",
    "name": "Customize Before CNY – Free Gifts & Sets",
    "shortTitle": "CNY Custom + Free Gifts",
    "category": "Nameplates",
    "categoryUrl": "/product-category/high-custom/pendant",
    "tones": [
      "Silver",
      "Gold"
    ],
    "primaryTone": "Multi-Tone",
    "note": "Pre-CNY custom jewelry slots with free gifts showcase",
    "videoUrl": "https://img.3654u.top/c365/site-assets/hot/v1/hot-52.mp4",
    "posterUrl": "https://img.3654u.top/c365/site-assets/hot/v1/hot-52.webp",
    "width": 720,
    "height": 1280,
    "ratio": 0.562,
    "durationSec": 17.79,
    "durationText": "0:18"
  },
  {
    "id": "hot-53",
    "name": "Christmas Giveaway Party – Win Custom Ice",
    "shortTitle": "Holiday Giveaway Party",
    "category": "Nameplates",
    "categoryUrl": "/product-category/high-custom/pendant",
    "tones": [
      "Silver",
      "Gold",
      "Rose Gold"
    ],
    "primaryTone": "Multi-Tone",
    "note": "Holiday giveaway party wall of custom iced pendants",
    "videoUrl": "https://img.3654u.top/c365/site-assets/hot/v1/hot-53.mp4",
    "posterUrl": "https://img.3654u.top/c365/site-assets/hot/v1/hot-53.webp",
    "width": 720,
    "height": 1280,
    "ratio": 0.562,
    "durationSec": 21.31,
    "durationText": "0:21"
  }
] as const

export const HOT_VIDEOS_BY_ID: Readonly<Record<string, HotStoryVideoItem>> = Object.freeze(
  Object.fromEntries(HOT_VIDEOS.map((item) => [item.id, item]))
)

export const HOT_STORY_VIDEOS: readonly HotStoryVideoItem[] = Object.freeze(
  HOT_STORY_VIDEO_ORDER.map((id) => HOT_VIDEOS_BY_ID[id]).filter(
    (item): item is HotStoryVideoItem => Boolean(item)
  )
)

/**
 * Strictly matches ONLY the root `/product-category/high-custom` page, leaving
 * child categories (`/product-category/high-custom/pendant`, etc.) and all
 * other category roots untouched.
 */
export function isHighCustomRootCategory(
  slug: readonly string[],
  nodeHandle: string
): boolean {
  return (
    slug.length === 1 &&
    slug[0]?.trim().toLowerCase() === 'high-custom' &&
    nodeHandle.trim().toLowerCase() === 'high-custom'
  )
}

export function filterVisibleSubcategories(
  subcategories: readonly CategoryNode[]
): CategoryNode[] {
  return subcategories.filter((child) => child.count === null || child.count > 0)
}

export function resolveHotColumnCount(viewportWidth: number): 2 | 3 | 4 {
  if (viewportWidth < 768) return 2
  if (viewportWidth < 1024) return 3
  return 4
}

export interface HighCustomIndexedProduct {
  readonly product: CatalogProductCard
  readonly index: number
  readonly ratio: number
  readonly cssAspectRatio: string
}

export function distributeCatalogMasonryColumns(
  products: readonly CatalogProductCard[],
  columnCount: number,
  estimatedColumnWidth: number,
  isMobile: boolean,
  measuredRatios?: WaterfallMeasuredRatioLookup | null
): HighCustomIndexedProduct[][] {
  const cols = Math.max(1, Math.floor(columnCount))
  const safeWidth = estimatedColumnWidth > 0 ? estimatedColumnWidth : 280
  const captionHeight = isMobile ? 64 : 78
  const heights = Array.from({ length: cols }, () => 0)
  const buckets: HighCustomIndexedProduct[][] = Array.from({ length: cols }, () => [])

  products.forEach((product, index) => {
    let shortest = 0
    for (let c = 1; c < cols; c += 1) {
      if (heights[c]! < heights[shortest]!) {
        shortest = c
      }
    }
    const aspect = computeWaterfallAspectRatio(product, 'natural', measuredRatios)
    const safeRatio = aspect.ratio > 0 ? aspect.ratio : 1
    buckets[shortest]!.push({
      product,
      index,
      ratio: safeRatio,
      cssAspectRatio: aspect.cssAspectRatio,
    })
    heights[shortest] = heights[shortest]! + safeWidth / safeRatio + captionHeight
  })

  return buckets
}

export type HighCustomFeedItem =
  | {
      readonly kind: 'product'
      readonly key: string
      readonly pinned: boolean
      readonly pinId?: string
      readonly pinPosition?: number
      readonly product: CatalogProductCard
    }
  | {
      readonly kind: 'daily_story'
      readonly key: string
      readonly pinned: true
      readonly pinId: string
      readonly pinPosition: number
      readonly story: HighCustomPinnedDailyStoryItem
    }

export interface HighCustomIndexedFeedItem {
  readonly item: HighCustomFeedItem
  readonly index: number
  readonly ratio: number
  readonly cssAspectRatio: string
}

export function isHighCustomPinsEligibleParams(
  params: Pick<
    ShopBrowseParams,
    'sort' | 'q' | 'tag' | 'collection' | 'feed' | 'page'
  >
): boolean {
  return (
    params.sort === 'menu_order' &&
    !params.q &&
    !params.tag &&
    !params.collection &&
    !params.feed &&
    params.page === 1
  )
}

export function toDailyStoryWaterfallMediaDimensions(
  story: HighCustomPinnedDailyStoryItem
): WaterfallMediaDimensions {
  return {
    id: story.id,
    image: story.cover_image_url,
    image_width: story.cover_image_width,
    image_height: story.cover_image_height,
    cover_video_url: story.cover_video_url,
    cover_video_width: story.cover_video_width,
    cover_video_height: story.cover_video_height,
    video_url: story.full_video_url,
    video_width: story.full_video_width,
    video_height: story.full_video_height,
  }
}

function formatDurationLabel(durationSec: number | null): string {
  if (
    typeof durationSec !== 'number' ||
    !Number.isFinite(durationSec) ||
    durationSec <= 0
  ) {
    return ''
  }
  const totalSec = Math.round(durationSec)
  const mins = Math.floor(totalSec / 60)
  const secs = totalSec % 60
  return `${mins}:${String(secs).padStart(2, '0')}`
}

export function toDailyStoryPlayerItem(
  story: HighCustomPinnedDailyStoryItem
): HotStoryVideoItem {
  const videoUrl = story.full_video_url ?? story.cover_video_url ?? ''
  const posterUrl = story.cover_image_url ?? ''
  const width =
    story.full_video_width ??
    story.cover_video_width ??
    story.cover_image_width ??
    720
  const height =
    story.full_video_height ??
    story.cover_video_height ??
    story.cover_image_height ??
    1280
  const safeRatio =
    width > 0 && height > 0 ? Number((width / height).toFixed(3)) : 0.563
  return {
    id: story.id,
    name: story.title,
    shortTitle: story.title,
    category: story.category ?? 'Custom',
    categoryUrl: story.category
      ? `/product-category/high-custom/${encodeURIComponent(story.category)}`
      : '/product-category/high-custom',
    tones: [],
    primaryTone: '',
    videoUrl,
    posterUrl,
    width,
    height,
    ratio: safeRatio,
    durationSec: story.duration_sec ?? 0,
    durationText: formatDurationLabel(story.duration_sec),
  }
}

export function buildHighCustomFeedItems(
  pins: readonly HighCustomPinItem[],
  products: readonly CatalogProductCard[]
): HighCustomFeedItem[] {
  const feed: HighCustomFeedItem[] = []
  const seenProductIds = new Set<string>()
  const seenStoryIds = new Set<string>()

  const orderedPins = pins
    .map((pin, idx) => ({ pin, idx }))
    .sort((a, b) =>
      a.pin.position !== b.pin.position
        ? a.pin.position - b.pin.position
        : a.idx - b.idx
    )

  for (const { pin } of orderedPins) {
    if (pin.kind === 'product') {
      if (seenProductIds.has(pin.product.id)) continue
      seenProductIds.add(pin.product.id)
      feed.push({
        kind: 'product',
        key: `pin:${pin.pin_id}`,
        pinned: true,
        pinId: pin.pin_id,
        pinPosition: pin.position,
        product: pin.product,
      })
    } else {
      if (seenStoryIds.has(pin.id)) continue
      seenStoryIds.add(pin.id)
      feed.push({
        kind: 'daily_story',
        key: `pin:${pin.pin_id}`,
        pinned: true,
        pinId: pin.pin_id,
        pinPosition: pin.position,
        story: pin,
      })
    }
  }

  for (const product of products) {
    if (seenProductIds.has(product.id)) continue
    seenProductIds.add(product.id)
    feed.push({
      kind: 'product',
      key: product.id,
      pinned: false,
      product,
    })
  }

  return feed
}

export function distributeHighCustomFeedColumns(
  items: readonly HighCustomFeedItem[],
  columnCount: number,
  estimatedColumnWidth: number,
  isMobile: boolean,
  measuredRatios?: WaterfallMeasuredRatioLookup | null
): HighCustomIndexedFeedItem[][] {
  const cols = Math.max(1, Math.floor(columnCount))
  const safeWidth = estimatedColumnWidth > 0 ? estimatedColumnWidth : 280
  const heights = Array.from({ length: cols }, () => 0)
  const buckets: HighCustomIndexedFeedItem[][] = Array.from(
    { length: cols },
    () => []
  )

  items.forEach((item, index) => {
    let shortest = 0
    for (let c = 1; c < cols; c += 1) {
      if (heights[c]! < heights[shortest]!) {
        shortest = c
      }
    }
    const mediaTarget: WaterfallMediaDimensions =
      item.kind === 'product'
        ? item.product
        : toDailyStoryWaterfallMediaDimensions(item.story)
    const aspect = computeWaterfallAspectRatio(
      mediaTarget,
      'natural',
      measuredRatios
    )
    const safeRatio = aspect.ratio > 0 ? aspect.ratio : 1
    const hasTitle =
      item.kind === 'product' ? true : item.story.title.trim().length > 0
    const captionHeight = hasTitle
      ? isMobile
        ? 64
        : 78
      : isMobile
        ? 48
        : 56
    buckets[shortest]!.push({
      item,
      index,
      ratio: safeRatio,
      cssAspectRatio: aspect.cssAspectRatio,
    })
    heights[shortest] =
      heights[shortest]! + safeWidth / safeRatio + captionHeight
  })

  return buckets
}

function formatMinorOrDecimalPrice(raw: string, currencyCode: string): string {
  const trimmed = raw.trim()
  if (!trimmed) return ''
  if (/^[$€£¥]/.test(trimmed)) return trimmed
  const num = Number(trimmed)
  if (!Number.isFinite(num)) return trimmed
  const symbol = currencyCode.toUpperCase() === 'USD' ? '$' : `${currencyCode.toUpperCase()} `
  const formatted = Number.isInteger(num)
    ? num.toLocaleString('en-US')
    : num.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })
  return `${symbol}${formatted}`
}

export function resolveHighCustomCardSubtitle(product: CatalogProductCard): string {
  const customDisplay = resolveCustomProductPricingDisplay(product.customPricing)
  if (customDisplay) {
    if (customDisplay.kind === 'range' || customDisplay.kind === 'single') {
      return customDisplay.deposit_label
        ? `${customDisplay.primary_label} · ${customDisplay.card_secondary_label}`
        : customDisplay.primary_label
    }
    if (customDisplay.kind === 'deposit_only') {
      return customDisplay.card_secondary_label
    }
    return 'Custom Quote · Made to order'
  }
  if (product.requiresQuote) {
    return 'Custom Quote'
  }
  if (product.price) {
    const formatted = formatMinorOrDecimalPrice(product.price, product.currencyCode || 'USD')
    if (formatted) {
      return product.hasFromPrefix ? `From ${formatted}` : formatted
    }
  }
  return 'Custom Quote'
}

export interface HighCustomCardSocialStats {
  readonly favoritesCount: number
  readonly showFavorites: boolean
  readonly ratingAvg: number | null
  readonly reviewCount: number
  readonly showRating: boolean
  readonly showReviewCountOnly: boolean
}

export function resolveHighCustomCardSocialStats(input: {
  favoritesCount: unknown
  ratingAvg: number | null | undefined
  reviewCount: number | null | undefined
}): HighCustomCardSocialStats {
  const favoritesCount = normalizeFavoritesCount(input.favoritesCount)
  const reviewCount =
    typeof input.reviewCount === 'number' &&
    Number.isFinite(input.reviewCount) &&
    input.reviewCount > 0
      ? Math.trunc(input.reviewCount)
      : 0
  const ratingAvg =
    typeof input.ratingAvg === 'number' &&
    Number.isFinite(input.ratingAvg) &&
    input.ratingAvg >= 1 &&
    input.ratingAvg <= 5
      ? Math.round(input.ratingAvg * 10) / 10
      : null
  const showRating = ratingAvg !== null && reviewCount > 0
  const showReviewCountOnly = !showRating && reviewCount > 0
  return {
    favoritesCount,
    showFavorites: favoritesCount > 0,
    ratingAvg,
    reviewCount,
    showRating,
    showReviewCountOnly,
  }
}

export function computeOptimisticFavoritesCount(
  currentCount: unknown,
  nextSaved: boolean
): number {
  const safeCurrent = normalizeFavoritesCount(currentCount)
  return Math.max(0, safeCurrent + (nextSaved ? 1 : -1))
}

export const MAX_DEDUP_BACKFILL_ATTEMPTS = 3

/**
 * Local link builder for `/product-category/high-custom` sort/filter links that
 * preserves the active `?sub=<handle>` subcategory (removing `sub` when on `All`).
 */
export function buildHighCustomFilterHref(
  basePath: string,
  params: Partial<ShopBrowseParams>,
  overrides: Partial<
    Record<keyof ShopBrowseParams, string | number | undefined | null>
  > = {},
  subHandle?: string | null
): string {
  const baseHref = buildCatalogHref(basePath, params, overrides)
  const cleanSub = subHandle?.trim()
  if (!cleanSub || cleanSub.toLowerCase() === 'all') {
    return baseHref
  }
  const [pathname, existingQuery = ''] = baseHref.split('?')
  const qs = new URLSearchParams(existingQuery)
  qs.set('sub', cleanSub)
  const query = qs.toString()
  return query ? `${pathname}?${query}` : pathname
}

/**
 * Pure horizontal scroll target calculation inside `.hc-pills` so selecting or
 * deep-linking a subcategory pill never scrolls outer ancestor containers vertically.
 */
export function computePillContainerScrollLeft(metrics: {
  containerScrollLeft: number
  containerClientWidth: number
  containerScrollWidth: number
  containerLeft: number
  pillLeft: number
  pillRight: number
  paddingPx?: number
}): number | null {
  const padding = metrics.paddingPx ?? 16
  const maxScroll = Math.max(
    0,
    metrics.containerScrollWidth - metrics.containerClientWidth
  )
  if (maxScroll <= 0) return null
  const pillRelLeft =
    metrics.pillLeft - metrics.containerLeft + metrics.containerScrollLeft
  const pillRelRight =
    metrics.pillRight - metrics.containerLeft + metrics.containerScrollLeft
  const visibleLeft = metrics.containerScrollLeft + padding
  const visibleRight =
    metrics.containerScrollLeft + metrics.containerClientWidth - padding
  if (pillRelLeft >= visibleLeft && pillRelRight <= visibleRight) {
    return null
  }
  const pillWidth = Math.max(0, pillRelRight - pillRelLeft)
  const centered = pillRelLeft - (metrics.containerClientWidth - pillWidth) / 2
  return Math.max(0, Math.min(maxScroll, Math.round(centered)))
}

/**
 * Computes the accurate mixed feed total so pinned products beyond the 60-ID
 * query exclusion cap (positions 61–120 in `All`) are never double-counted.
 */
export function computeHighCustomDisplayTotal(input: {
  feedItemCount: number
  pinnedItemCount: number
  serverTotalCount: number
  allPinnedProductCount: number
  queryExcludedProductCount: number
  clientFilteredDuplicateCount: number
  hasMore: boolean
}): number {
  const safeFeedCount = Math.max(0, Math.floor(input.feedItemCount))
  if (!input.hasMore) {
    return safeFeedCount
  }
  const overflowPinnedProducts = Math.max(
    0,
    input.allPinnedProductCount - input.queryExcludedProductCount
  )
  const duplicateOverlap = Math.max(
    overflowPinnedProducts,
    Math.max(0, input.clientFilteredDuplicateCount)
  )
  const estimatedRemainingCatalog = Math.max(
    0,
    input.serverTotalCount - duplicateOverlap
  )
  return Math.max(
    safeFeedCount,
    Math.max(0, input.pinnedItemCount) + estimatedRemainingCatalog
  )
}

export interface FetchCatalogBackfillOptions {
  startOffset: number
  limit: number
  seenProductIds: ReadonlySet<string>
  fetchPage: (
    offset: number,
    limit: number
  ) => Promise<{
    products: CatalogProductCard[]
    count: number
  }>
  isStale?: () => boolean
  maxBackfillAttempts?: number
}

export interface FetchCatalogBackfillResult {
  aborted: boolean
  freshProducts: CatalogProductCard[]
  nextOffset: number
  totalCount: number
  filteredDuplicateCount: number
  exhausted: boolean
  attempts: number
}

/**
 * Advances `offset` by raw server batch length (`incoming.length`) and dedups
 * against the full pinned+loaded Set. If an entire page is filtered out by
 * overflow pins (#61–120) while more server pages remain, automatically
 * backfills up to `maxBackfillAttempts` (default 3) and stops immediately on
 * empty batch, exhaustion, or stale/aborted request.
 */
export async function fetchCatalogProductsWithBackfill(
  options: FetchCatalogBackfillOptions
): Promise<FetchCatalogBackfillResult> {
  const maxBackfills = Math.max(
    0,
    Math.floor(options.maxBackfillAttempts ?? MAX_DEDUP_BACKFILL_ATTEMPTS)
  )
  const seen = new Set(options.seenProductIds)
  const freshProducts: CatalogProductCard[] = []
  let nextOffset = Math.max(0, Math.floor(options.startOffset))
  let totalCount = nextOffset
  let filteredDuplicateCount = 0
  let exhausted = false
  let attempts = 0

  while (true) {
    if (options.isStale?.()) {
      return {
        aborted: true,
        freshProducts,
        nextOffset,
        totalCount,
        filteredDuplicateCount,
        exhausted,
        attempts,
      }
    }
    attempts += 1
    const page = await options.fetchPage(nextOffset, options.limit)
    if (options.isStale?.()) {
      return {
        aborted: true,
        freshProducts,
        nextOffset,
        totalCount,
        filteredDuplicateCount,
        exhausted,
        attempts,
      }
    }

    const incoming = Array.isArray(page.products) ? page.products : []
    totalCount =
      typeof page.count === 'number' && Number.isFinite(page.count)
        ? Math.max(0, page.count)
        : nextOffset + incoming.length

    if (incoming.length === 0) {
      exhausted = true
      break
    }

    nextOffset += incoming.length
    for (const item of incoming) {
      if (seen.has(item.id)) {
        filteredDuplicateCount += 1
        continue
      }
      seen.add(item.id)
      freshProducts.push(item)
    }

    if (nextOffset >= totalCount) {
      exhausted = true
      break
    }
    if (freshProducts.length > 0) {
      break
    }
    if (attempts - 1 >= maxBackfills) {
      break
    }
  }

  return {
    aborted: false,
    freshProducts,
    nextOffset,
    totalCount,
    filteredDuplicateCount,
    exhausted,
    attempts,
  }
}
