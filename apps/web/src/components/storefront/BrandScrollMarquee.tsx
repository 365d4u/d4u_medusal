import { SITE_UI_ASSETS } from '@/lib/site-assets'
import { SafeMediaImage } from './SafeMediaImage'

const SETTING_BRAND_ICONS = [
  { alt: 'Lab Setting', src: SITE_UI_ASSETS.settings['01'] },
  { alt: 'Mosaic Setting', src: SITE_UI_ASSETS.settings['02'] },
  { alt: 'Woven Setting', src: SITE_UI_ASSETS.settings['03'] },
  { alt: 'Chandelier Setting', src: SITE_UI_ASSETS.settings['04'] },
  { alt: 'Enamel Setting', src: SITE_UI_ASSETS.settings['05'] },
  { alt: 'Galaxy Setting', src: SITE_UI_ASSETS.settings['06'] },
  { alt: 'Honeycomb Setting', src: SITE_UI_ASSETS.settings['07'] },
  { alt: 'Invisible Setting', src: SITE_UI_ASSETS.settings['08'] },
] as const

const REPEATED_SETS = [0, 1, 2, 3] as const

/**
 * 1:1 replica of the original `.scroll-brand` infinite horizontal marquee showcasing
 * the 8 diamond-setting craft style icons on `#f8f9fa`.
 */
export function BrandScrollMarquee() {
  return (
    <section
      aria-label="Setting Craftsmanship Styles"
      className="w-full max-w-[2800px] mx-auto my-[18px] md:my-[24px] overflow-hidden bg-[#f8f9fa] py-[18px] md:py-[24px]"
    >
      <div className="w-full">
        <div className="d4u-brand-marquee flex items-center gap-[40px] md:gap-[60px]">
          {REPEATED_SETS.map((setIdx) =>
            SETTING_BRAND_ICONS.map((icon, iconIdx) => (
              <div
                key={`${setIdx}-${iconIdx}`}
                aria-hidden={setIdx > 0}
                className="shrink-0 flex items-center justify-center px-[4px] py-[4px]"
              >
                <SafeMediaImage
                  src={icon.src}
                  sizes="(min-width: 768px) 86px, 65px"
                  thumbnail="icon"
                  width={923}
                  height={859}
                  alt={setIdx === 0 ? icon.alt : ''}
                  loading="lazy"
                  className="h-[60px] md:h-[80px] w-auto object-contain block transform-gpu backface-hidden transition-transform duration-300 ease-out hover:scale-[1.03]"
                />
              </div>
            ))
          )}
        </div>
      </div>
    </section>
  )
}
