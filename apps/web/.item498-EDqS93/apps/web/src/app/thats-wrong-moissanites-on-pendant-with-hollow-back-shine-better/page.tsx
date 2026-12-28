import type { Metadata } from 'next'
import { notFound } from 'next/navigation'
import { BlogArticleView } from '@/components/editorial/BlogArticleView'
import { getBlogArticleBySlug } from '@/content/pages/blog'
import { buildEditorialMetadata } from '@/lib/editorial-metadata'

const SLUG = 'thats-wrong-moissanites-on-pendant-with-hollow-back-shine-better'
const article = getBlogArticleBySlug(SLUG)

export const metadata: Metadata = buildEditorialMetadata({
  path: `/${SLUG}`,
  title: article?.title ?? 'Solid Back vs Hollow Back Moissanite Pendants',
  description:
    article?.excerpt ??
    'Why solid-back moissanite pendants reflect brighter light and resist oxidation longer than hollow-back pendants.',
  type: 'article',
})

export default function MoissaniteHollowBackArticlePage() {
  if (!article) notFound()
  return <BlogArticleView article={article} />
}
