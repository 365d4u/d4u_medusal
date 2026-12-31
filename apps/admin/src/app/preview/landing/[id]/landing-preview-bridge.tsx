'use client'

import { useCallback, useEffect, useRef, useState } from 'react'
import { withBasePath } from '@/lib/base-path'

export interface LandingPreviewBridgeProps {
  draftId: string
  loginHref: string
}

type BridgeState =
  | { status: 'loading' }
  | { status: 'redirecting' }
  | { status: 'forbidden'; message: string }
  | { status: 'gone'; message: string }
  | { status: 'error'; message: string }

export function LandingPreviewBridge({
  draftId,
  loginHref,
}: LandingPreviewBridgeProps) {
  const [state, setState] = useState<BridgeState>({ status: 'loading' })
  const formRef = useRef<HTMLFormElement | null>(null)
  const codeInputRef = useRef<HTMLInputElement | null>(null)
  const startedRef = useRef(false)

  const performHandoff = useCallback(async () => {
    setState({ status: 'loading' })
    try {
      const response = await fetch(withBasePath('/api/landing-preview/handoff'), {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/json',
        },
        credentials: 'same-origin',
        cache: 'no-store',
        body: JSON.stringify({ draft_id: draftId }),
      })

      if (response.status === 401) {
        window.location.replace(loginHref)
        return
      }

      const data = (await response.json().catch(() => null)) as {
        code?: string
        message?: string
        exchange_url?: string
      } | null

      if (response.status === 403) {
        setState({
          status: 'forbidden',
          message:
            data?.message ||
            '当前账号暂无查看该落地页预览的权限，请联系管理员开通「落地页草稿预览」或「落地页草稿编辑」权限。',
        })
        return
      }

      if (response.status === 404 || response.status === 410) {
        setState({
          status: 'gone',
          message:
            data?.message ||
            '该预览链接不存在、已过期或已被撤销，请重新生成预览链接。',
        })
        return
      }

      if (!response.ok || !data?.code || !data?.exchange_url) {
        setState({
          status: 'error',
          message: data?.message || '预览验证暂时失败，请稍后重试。',
        })
        return
      }

      setState({ status: 'redirecting' })

      const form = formRef.current
      const input = codeInputRef.current
      if (form && input) {
        form.action = data.exchange_url
        input.value = data.code
        form.submit()
      } else {
        const dynamicForm = document.createElement('form')
        dynamicForm.method = 'POST'
        dynamicForm.action = data.exchange_url
        dynamicForm.style.display = 'none'
        const hidden = document.createElement('input')
        hidden.type = 'hidden'
        hidden.name = 'code'
        hidden.value = data.code
        dynamicForm.appendChild(hidden)
        document.body.appendChild(dynamicForm)
        dynamicForm.submit()
      }
    } catch {
      setState({
        status: 'error',
        message: '网络连接异常，请检查网络后重试。',
      })
    }
  }, [draftId, loginHref])

  useEffect(() => {
    if (startedRef.current) return
    startedRef.current = true
    void performHandoff()
  }, [performHandoff])

  return (
    <main className="min-h-screen bg-background text-foreground flex items-center justify-center px-4 py-12">
      <form
        ref={formRef}
        method="POST"
        action=""
        className="hidden"
        aria-hidden="true"
      >
        <input ref={codeInputRef} type="hidden" name="code" value="" />
      </form>

      <div className="w-full max-w-[440px] rounded-xl border border-border bg-card p-7 sm:p-8">
        <div className="flex items-center justify-between border-b border-border pb-4 mb-6">
          <span className="text-[15px] font-semibold tracking-[0.08em] uppercase text-foreground">
            365D4U
          </span>
          <span className="inline-flex items-center rounded-full bg-muted border border-border px-3 py-1 text-[11px] font-medium text-foreground">
            受保护预览
          </span>
        </div>

        {state.status === 'loading' || state.status === 'redirecting' ? (
          <div className="space-y-3" data-testid="landing-preview-bridge-loading">
            <h1 className="text-[20px] font-semibold tracking-[-0.01em] text-foreground">
              {state.status === 'redirecting'
                ? '正在进入预览页面…'
                : '正在验证预览权限…'}
            </h1>
            <p className="text-[14px] leading-relaxed text-muted-foreground">
              验证通过后将自动跳转至受保护的落地页预览，无需重复操作。
            </p>
            <div className="pt-2">
              <div className="h-[3px] w-full overflow-hidden rounded-full bg-muted">
                <div className="h-full w-2/3 rounded-full bg-primary animate-pulse" />
              </div>
            </div>
          </div>
        ) : state.status === 'forbidden' ? (
          <div className="space-y-4" data-testid="landing-preview-bridge-forbidden">
            <h1 className="text-[20px] font-semibold tracking-[-0.01em] text-foreground">
              暂无访问权限
            </h1>
            <p className="text-[14px] leading-relaxed text-muted-foreground">
              {state.message}
            </p>
            <div className="pt-2 flex flex-wrap gap-2.5">
              <a
                href={withBasePath('/')}
                className="inline-flex items-center justify-center rounded-full bg-primary px-5 py-2.5 text-[13px] font-medium text-primary-foreground no-underline hover:bg-primary/90 transition-colors"
              >
                返回运营后台
              </a>
              <a
                href={loginHref}
                className="inline-flex items-center justify-center rounded-full border border-border bg-background px-5 py-2.5 text-[13px] font-medium text-foreground no-underline hover:border-foreground transition-colors"
              >
                切换账号登录
              </a>
            </div>
          </div>
        ) : state.status === 'gone' ? (
          <div className="space-y-4" data-testid="landing-preview-bridge-gone">
            <h1 className="text-[20px] font-semibold tracking-[-0.01em] text-foreground">
              预览链接已失效
            </h1>
            <p className="text-[14px] leading-relaxed text-muted-foreground">
              {state.message}
            </p>
            <div className="pt-2">
              <a
                href={withBasePath('/')}
                className="inline-flex items-center justify-center rounded-full bg-primary px-5 py-2.5 text-[13px] font-medium text-primary-foreground no-underline hover:bg-primary/90 transition-colors"
              >
                返回运营后台
              </a>
            </div>
          </div>
        ) : (
          <div className="space-y-4" data-testid="landing-preview-bridge-error">
            <h1 className="text-[20px] font-semibold tracking-[-0.01em] text-foreground">
              暂时无法打开预览
            </h1>
            <p className="text-[14px] leading-relaxed text-muted-foreground">
              {state.message}
            </p>
            <div className="pt-2 flex flex-wrap gap-2.5">
              <button
                type="button"
                onClick={() => void performHandoff()}
                className="inline-flex items-center justify-center rounded-full bg-primary px-5 py-2.5 text-[13px] font-medium text-primary-foreground hover:bg-primary/90 transition-colors cursor-pointer"
              >
                重新尝试
              </button>
              <a
                href={withBasePath('/')}
                className="inline-flex items-center justify-center rounded-full border border-border bg-background px-5 py-2.5 text-[13px] font-medium text-foreground no-underline hover:border-foreground transition-colors"
              >
                返回运营后台
              </a>
            </div>
          </div>
        )}
      </div>
    </main>
  )
}
