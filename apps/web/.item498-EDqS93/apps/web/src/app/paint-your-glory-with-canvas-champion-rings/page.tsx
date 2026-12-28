import type { Metadata } from 'next'
import { notFound } from 'next/navigation'
import { BlogArticleView } from '@/components/editorial/BlogArticleView'
import { getBlogArticleBySlug } from '@/content/pages/blog'
import { buildEditorialMetadata } from '@/lib/editorial-metadata'

const SLUG = 'paint-your-glory-with-canvas-champion-rings'
const article = getBlogArticleBySlug(SLUG)

export const metadata: Metadata = buildEditorialMetadata({
  path: `/${SLUG}`,
  title: article?.title ?? 'Paint Your Glory with Canvas Champion Rings',
  description:
    article?.excerpt ??
    'Discover Canvas Champion Rings with five ring body silhouettes, custom graphics and lettering, 1000+ D-color stones, and 5-layer surface protection.',
  type: 'article',
})

export default function CanvasChampionRingsArticlePage() {
  if (!article) notFound()
  return <BlogArticleView article={article} />
}
