import type { Metadata } from 'next'
import { cookies } from 'next/headers'
import { redirect } from 'next/navigation'
import { CategoryPageRenderer } from '@/components/catalog/CategoryPageRenderer'
import { SiteFooter } from '@/components/layout/SiteFooter'
import { SiteHeader } from '@/components/layout/SiteHeader'
import {
  DEFAULT_SHOP_PAGE_SIZE,
  fetchCatalogBrowse,
  fetchCategoryIndex,
  fetchShopFacets,
} from '@/lib/catalog-api'
import {
  buildAdminCategoryHandoffUrl,
  CATEGORY_PREVIEW_COOKIE_NAME,
  fetchCategoryPreviewInitialSnapshot,
  isValidCategoryPreviewId,
} from '@/lib/category-preview-bff'
import {
  fetchNavCategoryTree,
  fetchTopAnnouncements,
} from '@/lib/storefront-api'

export const dynamic = 'force-dynamic'

export const metadata: Metadata = {
  title: 'Category Preview | 365D4U',
  robots: {
    index: false,
    follow: false,
  },
}

function renderStatusNotice(params: {
  badge: string
  title: string
  description: string
  actionHref?: string
  actionLabel?: string
  testId: string
}) {
  return (
    <main
      data-testid={params.testId}
      className="min-h-screen bg-[#FFFFFF] text-[#111111] flex items-center justify-center px-4 py-12"
    >
      <div className="w-full max-w-[440px] rounded-xl border border-[#E5E5E5] bg-[#FFFFFF] p-7 sm:p-8 space-y-4">
        <div className="flex items-center justify-between border-b border-[#E5E5E5] pb-4">
          <span className="text-[15px] font-semibold tracking-[0.08em] uppercase text-[#0B0B0B]">
            365D4U
          </span>
          <span className="inline-flex items-center rounded-full bg-[#F6F6F6] border border-[#E5E5E5] px-3 py-1 text-[11px] font-medium text-[#111111]">
            {params.badge}
          </span>
        </div>
        <h1 className="m-0 text-[20px] font-semibold tracking-[-0.01em] text-[#0B0B0B]">
          {params.title}
        </h1>
        <p className="m-0 text-[14px] leading-relaxed text-[#444444]">
          {params.description}
        </p>
        {params.actionHref && params.actionLabel ? (
          <div className="pt-2">
            <a
              href={params.actionHref}
              className="inline-flex items-center justify-center rounded-full bg-[#111111] px-5 py-2.5 text-[13px] font-medium text-[#FFFFFF] no-underline hover:bg-[#2B2B2B] transition-colors"
            >
              {params.actionLabel}
            </a>
          </div>
        ) : null}
      </div>
    </main>
  )
}

export default async function ProtectedCategoryPreviewPage(props: {
  params: Promise<{ id: string }>
}) {
  const { id } = await props.params
  const draftId = typeof id === 'string' ? id.trim() : ''

  if (!isValidCategoryPreviewId(draftId)) {
    return renderStatusNotice({
      badge: '分类页预览',
      title: '预览链接不存在',
      description: '未找到有效的分类页预览标识，请确认链接是否完整。',
      testId: 'category-preview-not-found',
    })
  }

  const adminHandoffUrl = buildAdminCategoryHandoffUrl(draftId)
  const cookieStore = await cookies()
  const sessionToken = cookieStore.get(CATEGORY_PREVIEW_COOKIE_NAME)?.value?.trim()

  if (!sessionToken) {
    redirect(adminHandoffUrl)
  }

  const previewResult = await fetchCategoryPreviewInitialSnapshot(draftId, sessionToken)

  if (!previewResult.ok) {
    if (previewResult.status === 401) {
      redirect(adminHandoffUrl)
    }
    if (previewResult.status === 403) {
      return renderStatusNotice({
        badge: '访问受限',
        title: '暂无查看权限',
        description:
          '当前账号无权查看该分类页预览，请联系管理员开通「分类页预览」、「分类页编辑」或「分类页发布」权限。',
        testId: 'category-preview-forbidden',
      })
    }
    if (previewResult.status === 404) {
      return renderStatusNotice({
        badge: '链接不存在',
        title: '未找到对应草稿',
        description: '该分类页草稿不存在或已被清理，请重新确认预览链接。',
        testId: 'category-preview-not-found',
      })
    }
    if (previewResult.status === 410) {
      return renderStatusNotice({
        badge: '链接已失效',
        title: '预览链接已过期或已撤销',
        description: '该分类页预览链接已超过有效期、已发布或已被撤销，无法继续查看。',
        testId: 'category-preview-gone',
      })
    }
    return renderStatusNotice({
      badge: '服务繁忙',
      title: '暂时无法加载预览',
      description: '分类页预览数据暂时繁忙，请稍后刷新页面重试。',
      actionHref: `/preview/category/${encodeURIComponent(draftId)}`,
      actionLabel: '重新加载',
      testId: 'category-preview-unavailable',
    })
  }

  const { draft, category, config, live_version, featured_carousels } = previewResult.data
  const mainSection = config.sections.find((s) => s.type === 'product_collection')
  const pageSize = mainSection?.page_size ?? DEFAULT_SHOP_PAGE_SIZE
  const defaultSort = config.filters.default_sort ?? 'menu_order'

  const categoryIndex = await fetchCategoryIndex({ timeoutMs: 5000 }).catch(() => ({
    roots: [],
    byId: new Map(),
    byPath: new Map(),
    byHandle: new Map(),
  }))
  const liveNode = categoryIndex.byId.get(category.id) ?? null
  const basePath = liveNode?.href ?? `/product-category/${encodeURIComponent(category.handle)}`

  const browseParams = {
    sort: defaultSort,
    page: 1,
    limit: pageSize,
    category: category.id,
  }

  const [browseResult, facets, announcements, navItems] = await Promise.all([
    fetchCatalogBrowse(browseParams, { categoryIndex }),
    fetchShopFacets({ categoryIndex }),
    fetchTopAnnouncements({ timeoutMs: 1500 }).catch(() => []),
    fetchNavCategoryTree({ timeoutMs: 1500 }).catch(() => []),
  ])

  const breadcrumbs = [
    { label: 'Home', href: '/' },
    { label: 'Shop', href: '/shop' },
    { label: category.name },
  ]

  return (
    <div data-testid="category-preview-shell" data-clarity-mask="true" className="min-h-screen flex flex-col bg-white">
      {/* Minimal 1-line solid black preview status bar */}
      <div
        data-testid="category-preview-status-bar"
        className="sticky top-0 z-50 w-full bg-[#0B0B0B] text-white border-b border-[#222222]"
      >
        <div className="mx-auto max-w-[1340px] px-4 sm:px-5 h-10 flex items-center justify-between gap-3 text-[12px] tabular-nums">
          <div className="flex items-center gap-2.5 min-w-0 truncate">
            <span className="inline-flex items-center rounded-full bg-white text-[#0B0B0B] px-2 py-0.5 text-[10.5px] font-semibold shrink-0">
              PREVIEW
            </span>
            <span className="font-medium truncate">{category.name}</span>
            <span className="text-white/60 shrink-0">
              r{draft.revision}
              {live_version !== null ? ` · live v${live_version}` : ' · default'}
            </span>
          </div>
          <a
            href={`/preview/category/${encodeURIComponent(draftId)}`}
            className="text-white/80 hover:text-white no-underline shrink-0"
          >
            Refresh
          </a>
        </div>
      </div>

      <SiteHeader
        announcement={announcements[0]}
        announcements={announcements}
        navItems={navItems}
        previewMode
      />

      <div className="flex-1">
        <CategoryPageRenderer
          config={config}
          basePath={basePath}
          categoryName={category.name}
          breadcrumbs={breadcrumbs}
          params={browseParams}
          result={browseResult}
          facets={facets}
          subcategories={liveNode?.children ?? []}
          activeCategoryHandle={category.handle}
          categoryId={category.id}
          featuredCarousels={featured_carousels}
          previewMode
        />
      </div>

      <SiteFooter previewMode />
    </div>
  )
}
