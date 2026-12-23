import type { Metadata } from 'next'
import { withBasePath } from '@/lib/base-path'
import { buildLoginRedirectTarget } from '@/lib/bff/cookies'
import { isValidCategoryDraftId } from '@/lib/category-preview-handoff'
import { CategoryPreviewBridge } from './category-preview-bridge'

export const dynamic = 'force-dynamic'

// The edge appends no-referrer after Next's headers. Set the document policy
// here too so the form sends the admin origin without disclosing the draft path.
export const metadata: Metadata = { referrer: 'strict-origin' }

export default async function CategoryPreviewHandoffPage(props: {
  params: Promise<{ id: string }>
}) {
  const { id } = await props.params
  const draftId = typeof id === 'string' ? id.trim() : ''

  if (!isValidCategoryDraftId(draftId)) {
    return (
      <main className="min-h-screen bg-[#FFFFFF] text-[#111111] flex items-center justify-center px-4 py-12">
        <div className="w-full max-w-[440px] rounded-xl border border-[#E5E5E5] bg-[#FFFFFF] p-7 sm:p-8 space-y-4">
          <div className="flex items-center justify-between border-b border-[#E5E5E5] pb-4">
            <span className="text-[15px] font-semibold tracking-[0.08em] uppercase text-[#0B0B0B]">
              365D4U
            </span>
            <span className="inline-flex items-center rounded-full bg-[#F6F6F6] border border-[#E5E5E5] px-3 py-1 text-[11px] font-medium text-[#111111]">
              分类页受保护预览
            </span>
          </div>
          <h1 className="text-[20px] font-semibold tracking-[-0.01em] text-[#0B0B0B]">
            预览链接无效
          </h1>
          <p className="text-[14px] leading-relaxed text-[#444444]">
            未识别到有效的分类页预览标识，请检查链接是否完整。
          </p>
          <div className="pt-2">
            <a
              href={withBasePath('/')}
              className="inline-flex items-center justify-center rounded-full bg-[#111111] px-5 py-2.5 text-[13px] font-medium text-[#FFFFFF] no-underline hover:bg-[#2B2B2B] transition-colors"
            >
              返回运营后台
            </a>
          </div>
        </div>
      </main>
    )
  }

  const loginHref = withBasePath(
    buildLoginRedirectTarget(`/preview/category/${encodeURIComponent(draftId)}`)
  )

  return <CategoryPreviewBridge draftId={draftId} loginHref={loginHref} />
}
