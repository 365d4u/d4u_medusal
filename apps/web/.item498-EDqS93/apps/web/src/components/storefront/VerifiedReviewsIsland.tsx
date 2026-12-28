import { fetchHomeReviews } from '@/lib/storefront-api'
import { VerifiedReviewsGallery } from './VerifiedReviewsGallery'

/**
 * Dynamic server island fetching fresh `no-store` verified reviews so random
 * client testimonials stay current without blocking the rest of the homepage.
 */
export async function VerifiedReviewsIsland() {
  const reviews = await fetchHomeReviews()
  if (reviews.length === 0) return null
  return <VerifiedReviewsGallery reviews={reviews} />
}
