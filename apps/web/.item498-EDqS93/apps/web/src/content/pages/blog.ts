import { VERIFIED_EDITORIAL_MEDIA } from './editorial-routes.ts'

export type BlogContentBlock =
  | { type: 'heading'; text: string }
  | { type: 'subheading'; text: string }
  | { type: 'paragraph'; text: string; emphasis?: 'lead' | 'strong' }
  | { type: 'list'; items: readonly string[]; ordered?: boolean }
  | { type: 'callout'; tone?: 'neutral' | 'warning' | 'gold'; title: string; text: string }
  | { type: 'image'; src: string; alt: string; caption?: string }
  | { type: 'video'; src: string; caption?: string }

export interface BlogArticle {
  slug: string
  path: `/${string}`
  title: string
  category: string
  readTime: string
  excerpt: string
  coverImage: string
  coverAlt: string
  blocks: readonly BlogContentBlock[]
}

export const BLOG_ARTICLES: readonly BlogArticle[] = [
  {
    slug: 'thats-wrong-moissanites-on-pendant-with-hollow-back-shine-better',
    path: '/thats-wrong-moissanites-on-pendant-with-hollow-back-shine-better',
    title: 'That’s WRONG ! Moissanites on Pendant with Hollow Back Shine Better??',
    category: 'Stone Craft & Optics',
    readTime: '4 min read',
    excerpt:
      'Why solid-back pendants reflect more brilliance, resist dust and oil buildup, and stay brighter longer than hollow-back settings.',
    coverImage: VERIFIED_EDITORIAL_MEDIA.settingGalaxy,
    coverAlt: 'Close-up of brilliant VVS moissanite setting on solid metal backing',
    blocks: [
      {
        type: 'paragraph',
        emphasis: 'lead',
        text: 'We will help you figure out the real optical and craftsmanship reasons behind solid-back versus hollow-back moissanite pendants in this guide.',
      },
      {
        type: 'heading',
        text: '1. What determines the sparkle of your moissanite pendant?',
      },
      {
        type: 'paragraph',
        text: 'When you see stones shining, that brilliance comes from reflection. Light entering a well-cut moissanite reflects back toward the viewer from the direction it entered, scattering into colorful fire. For a precision-cut moissanite, light coming from off-axis angles is reflected back along the path it entered—meaning how bright the stone looks depends on the intensity of light from the front, where you look at it.',
      },
      {
        type: 'paragraph',
        text: 'For pendants with a hollow back, the holes left around the base of the stones—supposedly to let light enter from behind—do not improve brilliance. Beyond the physics of internal reflection, when a pendant rests against your chest, light cannot enter through the back of it anyway.',
      },
      {
        type: 'callout',
        tone: 'gold',
        title: 'Why Solid-Back Settings Act Like a Mirror',
        text: 'For solid-back pendants, the polished silver backing sits directly behind the stones like a mirror, reflecting light that might otherwise escape. Even in dim lighting, this strengthened light return paired with metallic luster keeps your moissanite stones radiant.',
      },
      {
        type: 'heading',
        text: '2. Why hollow backs cause maintenance issues on iced-out custom pieces',
      },
      {
        type: 'paragraph',
        text: 'Just like natural diamonds, moissanites easily attract dust and skin oils. When a custom pendant set with thousands of stones has open holes behind every stone, wider exposure to dust, moisture, and oils causes the stones to look cloudy or “grey” much faster—sometimes within just a few weeks.',
      },
      {
        type: 'paragraph',
        text: 'Open back holes also accelerate oxidation on the interior of the pendant without providing any optical benefit. With a solid back, the metal behind the stones acts as a protective shield against dust, water, and oil while you wear the piece, preserving its shine longer and reducing how often it needs deep cleaning.',
      },
      {
        type: 'heading',
        text: '3. Stone quality: Clarity and Cut matter most',
      },
      {
        type: 'paragraph',
        text: 'As with natural diamonds, the 4C principles apply to moissanite—and among them, clarity and cut influence brilliance the most:',
      },
      {
        type: 'list',
        items: [
          'Clarity: Determines how clean and unobstructed light passes through the crystal without internal inclusions.',
          'Cut: Governs the facet symmetry and proportions that gather ambient light and return it directly to your eyes.',
        ],
      },
      {
        type: 'paragraph',
        text: 'We use VVS moissanites in D color—top-grade colorless quality—in brilliant cut so that every angle gathers and reflects light like a mirror, even in faint lighting.',
      },
    ],
  },
  {
    slug: 'paint-your-glory-with-canvas-champion-rings',
    path: '/paint-your-glory-with-canvas-champion-rings',
    title: 'Paint Your Glory with Canvas Champion Rings',
    category: 'Custom Rings',
    readTime: '5 min read',
    excerpt:
      'Explore the 5 Canvas Champion Ring silhouettes, $490–$550 direct-to-client custom pricing, D-color stone selection, and 5-layer surface protection.',
    coverImage: VERIFIED_EDITORIAL_MEDIA.settingHoneycomb,
    coverAlt: 'Custom iced-out Canvas Champion Ring craftsmanship showcase',
    blocks: [
      {
        type: 'paragraph',
        emphasis: 'lead',
        text: 'The word “Canvas” represents endless creative space and possibilities. We incorporate this concept into every Canvas Champion Ring because we believe every customer should have the freedom to draw and create on their own ring—whether patterns or text—to reflect their personal story and style.',
      },
      {
        type: 'heading',
        text: 'Diverse Style Choices & Full Custom Expression',
      },
      {
        type: 'paragraph',
        text: 'Currently, we offer five distinct ring body styles to match your aesthetic, paired with comprehensive custom design across both the ring face and side panels so geometric motifs, emblems, and custom lettering become an extension of your identity.',
      },
      {
        type: 'heading',
        text: 'Pricing Principles of Canvas Championship Rings',
      },
      {
        type: 'paragraph',
        text: 'Choosing a CANVAS ring means choosing an individualized jewelry experience backed by high quality and accessible pricing. To deliver exceptional value, we follow three core principles:',
      },
      {
        type: 'list',
        items: [
          'In-house design team and factory production: Because our designers and craftsmen focus exclusively on custom clients, we respond flexibly to your ideas and adjust solutions to fit your budget with direct-from-atelier pricing.',
          'One-on-one customization approval: Every piece moves step-by-step from requirements confirmation to initial draft, 3D modeling, and production—with your approval at every stage.',
          'Streamlined modeling and manufacturing: Close collaboration between our CAD designers and bench jewelers optimizes production speed and reduces overhead without sacrificing detail.',
        ],
      },
      {
        type: 'callout',
        tone: 'gold',
        title: 'Transparent $490–$550 Pricing & Payment Plans',
        text: 'With a price range of $490–$550, you receive our standard custom jewelry craftsmanship—with flexible payment plan options also available.',
      },
      {
        type: 'heading',
        text: 'Craftsmanship & Quality Specifications',
      },
      {
        type: 'paragraph',
        text: 'Every Canvas Champion Ring is built with meticulously selected D-color gemstones. Only 1 out of every 3 finished stones meets our D-color standard. Each ring incorporates over 1,000 gemstones, with an experienced master spending an average of 5,400 seconds selecting stones for a single Champion Ring. Each ring weighs over 40–60g for substantial presence on the hand.',
      },
      {
        type: 'subheading',
        text: '925 Sterling Silver Base with 5 Layers of Surface Protection',
      },
      {
        type: 'list',
        ordered: true,
        items: [
          'First layer — Thick silver: Smooths and refines the base surface finish.',
          'Second layer — Palladium metal: Provides strong wear resistance and anti-oxidation protection.',
          'Third layer — Rhodium / 14k gold metal: Enhances brightness and delivers a rich, lustrous precious-metal finish.',
          'Fourth layer — Nano high-transparency polymer protective layer: Covers the entire ring for abrasion resistance.',
          'Fifth layer — Nano high-hardness diamond film protective layer: Doubles protection on high-wear contact surfaces.',
        ],
      },
      {
        type: 'paragraph',
        text: 'After all 1,000+ gemstones are set, each stone is individually calibrated to verify alignment and security.',
      },
      {
        type: 'heading',
        text: 'Why Direct-to-Client Craftsmanship Matters',
      },
      {
        type: 'list',
        items: [
          'Lean in-house management and direct design-to-factory production eliminate unnecessary middlemen.',
          'More clients can experience bespoke, heavy-weight custom rings at a fair, transparent price without compromising craftsmanship.',
        ],
      },
    ],
  },
  {
    slug: 'how-to-make-dental-impressions',
    path: '/how-to-make-dental-impressions',
    title: 'How to make dental impressions',
    category: 'Grillz Care & Sizing',
    readTime: '6 min read',
    excerpt:
      'Step-by-step guide to mixing impression putty, taking 2 accurate sets of upper and lower dental molds, inspecting quality, and packing them safely.',
    coverImage: VERIFIED_EDITORIAL_MEDIA.settingInvisible,
    coverAlt: 'Precision custom grillz and jewelry craftsmanship guide',
    blocks: [
      {
        type: 'heading',
        text: '1. Begin with the essentials',
      },
      {
        type: 'list',
        items: [
          'Trays: Ensure you have the correct-sized tray for the upper and lower arches.',
          'Timer: Use a timer to monitor impression time for precise results (the whole process from mixing material to finishing takes around 3–4 minutes).',
          'Putty: Keep the putty cans within reach, but wait until you are ready before mixing them.',
          'Gloves: Maintain cleanliness and prevent contamination by wearing gloves.',
        ],
      },
      {
        type: 'heading',
        text: '2. Prepare before you begin',
      },
      {
        type: 'list',
        items: [
          'Thoroughly wash your hands to ensure cleanliness.',
          'Brush and floss between your teeth for optimal impressions.',
          'Test-fit your trays beforehand so they fit comfortably over your arch.',
        ],
      },
      {
        type: 'heading',
        text: '3. Keys to a good impression',
      },
      {
        type: 'list',
        items: [
          'Properly mix the putty: Achieve a uniform color by quickly and evenly mixing the blue and white putties.',
          'Use fresh putty for each impression: Apply equal pressure around your teeth and gums for accuracy.',
          'Keep the tray completely steady: Once placed in your mouth, do not move or wiggle the tray.',
          'Capture molars and gum line clearly: Getting a full imprint avoids redoing impressions and guarantees a precise fit.',
        ],
      },
      {
        type: 'heading',
        text: '4. Step-by-step molding process',
      },
      {
        type: 'list',
        ordered: true,
        items: [
          'Separate the trays for upper and lower arches, starting with the upper teeth impressions.',
          'Put on gloves and mix the white and blue putties within 60 seconds until one uniform color is achieved (no streaks).',
          'Roll the mixed putty between your palms into a uniform 4-inch cylinder and press it evenly into the tray’s U-shaped channel.',
          'Place the tray steadily into your mouth so your teeth sit centered in the putty, capturing the molars and gum line. Hold steady without moving for 3 minutes.',
          'Gently remove the tray and wipe away any residue with a clean towel.',
          'Repeat to create 2 upper impressions and 2 lower impressions (4 samples total / 2 complete sets) in case one cannot be used.',
          'Take smile reference photos using the cheek retractor under good lighting or phone flash: front teeth, right side, left side, lower molars, and upper molars.',
        ],
      },
      {
        type: 'heading',
        text: '5. How to pack and ship back to us',
      },
      {
        type: 'paragraph',
        text: 'First, send us clear photos from multiple angles (or a short video) of your finished molds so our team can inspect every tooth from different angles. Once we confirm the molds are usable, pack both complete sets carefully in a small protective parcel—do not ship back the bulky original kit box.',
      },
      {
        type: 'heading',
        text: '6. How to inspect whether your mold is usable',
      },
      {
        type: 'paragraph',
        text: 'After finishing your first upper and lower molds, verify these three quality checks before carefully removing them from the trays (without breaking them) and completing your second set:',
      },
      {
        type: 'list',
        ordered: true,
        items: [
          'Every individual tooth is clearly and continuously visible with no breaks.',
          'The tooth surfaces are smooth without cracks, air bubbles, or accumulated protrusions.',
          'Clear squeeze marks are visible along the gum line.',
        ],
      },
      {
        type: 'subheading',
        text: 'Common reasons a mold cannot be used',
      },
      {
        type: 'list',
        items: [
          'Case 1 — Off-center or too far in: Biting too far inside or to one side prevents capturing a complete tooth model.',
          'Case 2 — Complete bite collapse: Putty must be spread evenly to every corner of the tray and kept centered rather than pushed too far back.',
          'Case 3 — Chipped lower teeth imprints: Placing the tray too deep in the mouth cuts off the front/lower teeth edges; keep teeth centered in the putty.',
          'Case 4 — Bite too shallow: Not pressing firmly enough fails to register the full tooth height and gum line.',
        ],
      },
      {
        type: 'heading',
        text: '7. What to do if the mold cannot be used',
      },
      {
        type: 'paragraph',
        text: 'Please take your time to make the cleanest impressions possible. If our inspection finds the molds cannot be used for casting, you have three convenient options:',
      },
      {
        type: 'list',
        ordered: true,
        items: [
          'We can ship replacement impression kits to you ($100 covers materials and shipping fee).',
          'Visit a local dentist to obtain a digital 3D tooth scan file and email it directly to us (often the fastest and most accurate option).',
          'Purchase 2 sets of dental impression mold kits locally or from Amazon and send the completed impressions to us.',
        ],
      },
    ],
  },
  {
    slug: 'a-better-solution-for-a-more-comfortable-and-secure-grillz-fit',
    path: '/a-better-solution-for-a-more-comfortable-and-secure-grillz-fit',
    title: 'A Better Solution for a More Comfortable and Secure grillz Fit',
    category: 'Grillz Care & Sizing',
    readTime: '3 min read',
    excerpt:
      'A quick 4-step hot-water molding guide with real studio photo and video walkthroughs for achieving a snug, secure, and comfortable grillz fit.',
    coverImage: VERIFIED_EDITORIAL_MEDIA.grillzFitMaterial,
    coverAlt: 'Grillz fitting molding material placed inside custom grillz',
    blocks: [
      {
        type: 'paragraph',
        emphasis: 'lead',
        text: 'Today, we have an improved fitting method to help you wear your grillz more comfortably and securely. Follow this quick 4-step guide:',
      },
      {
        type: 'heading',
        text: 'Step 1: Prepare hot water',
      },
      {
        type: 'paragraph',
        text: 'Prepare boiling water at a temperature of at least 80°C (176°F).',
      },
      {
        type: 'heading',
        text: 'Step 2: Position the fitting material',
      },
      {
        type: 'paragraph',
        text: 'Take out the provided fitting material and place it inside your grillz. Use approximately 1/2 to 2/3 of the interior space inside the grillz.',
      },
      {
        type: 'image',
        src: VERIFIED_EDITORIAL_MEDIA.grillzFitMaterial,
        alt: 'Proper placement of molding material filling 1/2 to 2/3 of the interior of the grillz',
        caption: 'Fill approximately 1/2 to 2/3 of the interior channel with the fitting material before submerging.',
      },
      {
        type: 'heading',
        text: 'Step 3: Submerge until transparent',
      },
      {
        type: 'paragraph',
        text: 'Place the grillz (with the material inside) into a bowl and slowly pour in the hot water until fully submerged. Once the material becomes transparent, let it soak for another 3–5 minutes. Remove the grillz and let them cool slightly until warm—not too hot to touch—then they are ready to wear.',
      },
      {
        type: 'callout',
        tone: 'warning',
        title: 'Pour Gently',
        text: 'Pour hot water slowly so the fitting material is not displaced out of the grillz channel. You may top up with a little extra hot water to keep the temperature steady.',
      },
      {
        type: 'video',
        src: VERIFIED_EDITORIAL_MEDIA.grillzFitVideoStep3,
        caption: 'Step 3 demonstration: submerging the grillz until the fitting bar turns fully transparent.',
      },
      {
        type: 'heading',
        text: 'Step 4: Mold firmly and let set',
      },
      {
        type: 'paragraph',
        text: 'When fitting the grillz, start by biting down firmly on either your upper or lower teeth first to create a snug fit, then repeat for the other set. Keep both grillz in place for at least 10 minutes until the material turns solid white. Once hardened, your grillz are ready for regular wear.',
      },
      {
        type: 'callout',
        tone: 'neutral',
        title: 'Optional — Speed Up the Setting Process',
        text: 'Prepare a cup of cold water. While wearing the grillz during setting, rinse your mouth repeatedly with cold water to cool and harden the material faster.',
      },
      {
        type: 'video',
        src: VERIFIED_EDITORIAL_MEDIA.grillzFitVideoStep4A,
        caption: 'Step 4 walkthrough (Part 1): seating the grillz firmly for a secure impression.',
      },
      {
        type: 'video',
        src: VERIFIED_EDITORIAL_MEDIA.grillzFitVideoStep4B,
        caption: 'Step 4 walkthrough (Part 2): verifying the cooled, snug white mold fit.',
      },
      {
        type: 'heading',
        text: 'Additional Tips',
      },
      {
        type: 'list',
        items: [
          'When you are not wearing the grillz, simply remove them as usual and store them cleanly—they will remain molded and ready for your next wear.',
          'After multiple uses, if you ever want to refresh the fit, soak both the grillz and the material in boiling water again and repeat the steps above to remold.',
        ],
      },
    ],
  },
] as const

export function getBlogArticleBySlug(slug: string): BlogArticle | undefined {
  return BLOG_ARTICLES.find((article) => article.slug === slug)
}
