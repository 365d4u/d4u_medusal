import type { Metadata } from 'next'
import { cookies } from 'next/headers'
import { redirect } from 'next/navigation'
import { LandingPreviewClient } from '@/components/landing/LandingPreviewClient'
import {
  buildAdminLandingHandoffUrl,
  fetchLandingPreviewInitialSnapshot,
  isValidLandingPreviewId,
  LANDING_PREVIEW_COOKIE_NAME,
} from '@/lib/landing-preview-bff'
import {
  fetchNavCategoryTree,
  fetchTopAnnouncements,
} from '@/lib/storefront-api'

export const dynamic = 'force-dynamic'

export const metadata: Metadata = {
  title: 'Landing Preview | 365D4U',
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

export default async function ProtectedLandingPreviewPage(props: {
  params: Promise<{ id: string }>
}) {
  const { id } = await props.params
  const draftId = typeof id === 'string' ? id.trim() : ''

  if (!isValidLandingPreviewId(draftId)) {
    return renderStatusNotice({
      badge: '受保护预览',
      title: '预览链接不存在',
      description: '未找到有效的落地页预览标识，请确认链接是否完整。',
      testId: 'landing-preview-not-found',
    })
  }

  const adminHandoffUrl = buildAdminLandingHandoffUrl(draftId)
  const cookieStore = await cookies()
  const sessionToken = cookieStore.get(LANDING_PREVIEW_COOKIE_NAME)?.value?.trim()

  if (!sessionToken) {
    redirect(adminHandoffUrl)
  }

  const result = await fetchLandingPreviewInitialSnapshot(draftId, sessionToken)

  if (!result.ok) {
    if (result.status === 401) {
      redirect(adminHandoffUrl)
    }
    if (result.status === 403) {
      return renderStatusNotice({
        badge: '访问受限',
        title: '暂无查看权限',
        description:
          '当前账号无权查看该落地页预览，请联系管理员开通「落地页草稿预览」或「落地页草稿编辑」权限。',
        testId: 'landing-preview-forbidden',
      })
    }
    if (result.status === 404) {
      return renderStatusNotice({
        badge: '链接不存在',
        title: '未找到对应草稿',
        description: '该落地页草稿不存在或已被清理，请重新确认预览链接。',
        testId: 'landing-preview-not-found',
      })
    }
    if (result.status === 410) {
      return renderStatusNotice({
        badge: '链接已失效',
        title: '预览链接已过期或已撤销',
        description: '该落地页预览链接已超过有效期或已被撤销，无法继续查看。',
        testId: 'landing-preview-gone',
      })
    }
    return renderStatusNotice({
      badge: '服务繁忙',
      title: '暂时无法加载预览',
      description: '商品数据暂时繁忙，请稍后刷新页面重试。',
      actionHref: `/preview/landing/${encodeURIComponent(draftId)}`,
      actionLabel: '重新加载',
      testId: 'landing-preview-unavailable',
    })
  }

  const [announcements, navItems] = await Promise.all([
    fetchTopAnnouncements({ timeoutMs: 1500 }).catch(() => []),
    fetchNavCategoryTree({ timeoutMs: 1500 }).catch(() => []),
  ])

  return (
    <LandingPreviewClient
      initialSnapshot={result.snapshot}
      adminHandoffUrl={adminHandoffUrl}
      navItems={navItems}
      announcements={announcements}
    />
  )
}
