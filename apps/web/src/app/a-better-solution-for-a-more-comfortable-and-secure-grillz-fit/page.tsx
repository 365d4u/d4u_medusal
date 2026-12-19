import type { Metadata } from 'next'
import { notFound } from 'next/navigation'
import { BlogArticleView } from '@/components/editorial/BlogArticleView'
import { getBlogArticleBySlug } from '@/content/pages/blog'
import { buildEditorialMetadata } from '@/lib/editorial-metadata'

const SLUG = 'a-better-solution-for-a-more-comfortable-and-secure-grillz-fit'
const article = getBlogArticleBySlug(SLUG)

export const metadata: Metadata = buildEditorialMetadata({
  path: `/${SLUG}`,
  title: article?.title ?? 'A Better Solution for a More Comfortable and Secure Grillz Fit',
  description:
    article?.excerpt ??
    'Step-by-step hot water grillz fitting guide with photo and video walkthroughs for a comfortable, snug, and secure custom fit.',
  type: 'article',
})

export default function GrillzFitArticlePage() {
  if (!article) notFound()
  return <BlogArticleView article={article} />
}
