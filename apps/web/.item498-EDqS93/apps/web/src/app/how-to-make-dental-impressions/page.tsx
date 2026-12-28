import type { Metadata } from 'next'
import { notFound } from 'next/navigation'
import { BlogArticleView } from '@/components/editorial/BlogArticleView'
import { getBlogArticleBySlug } from '@/content/pages/blog'
import { buildEditorialMetadata } from '@/lib/editorial-metadata'

const SLUG = 'how-to-make-dental-impressions'
const article = getBlogArticleBySlug(SLUG)

export const metadata: Metadata = buildEditorialMetadata({
  path: `/${SLUG}`,
  title: article?.title ?? 'How to Make Dental Impressions',
  description:
    article?.excerpt ??
    'Step-by-step guide to making clean upper and lower dental impressions at home for custom grillz, inspecting mold quality, and shipping safely.',
  type: 'article',
})

export default function DentalImpressionsArticlePage() {
  if (!article) notFound()
  return <BlogArticleView article={article} />
}
