import { defineWidgetConfig } from '@medusajs/admin-sdk'
import { useEffect, useState } from 'react'

const FeishuLogin = () => {
  const [settings, setSettings] = useState({ enabled: false, adminOnly: false })
  useEffect(() => {
    const request = new AbortController()
    fetch('/api/staff/feishu/config', { signal: request.signal })
      .then(async response => {
        if (!response.ok) return
        const config = await response.json()
        if (!request.signal.aborted) {
          setSettings({ enabled: config?.enabled === true, adminOnly: config?.adminOnly === true })
        }
      })
      .catch(() => {})
    return () => request.abort()
  }, [])

  if (!settings.enabled) return null
  const failed = new URLSearchParams(location.search).has('sso_error')
  return (
    <div>
      {failed && (
        <p role="alert" className="text-ui-fg-error mb-3 text-sm">
          {settings.adminOnly ? '飞书登录未成功，请重试或使用账号密码登录。' : 'Feishu sign-in could not be completed. Please try again.'}
        </p>
      )}
      {!settings.adminOnly && <p className="mb-3 text-sm">Sign in with Feishu to create and view invoices. No account assignment is required.</p>}
      <a href="/api/staff/feishu/start?target=admin" className="bg-ui-bg-base hover:bg-ui-bg-base-hover border-ui-border-base text-ui-fg-base block rounded-md border px-3 py-2 text-center text-sm">
        {settings.adminOnly ? '使用飞书登录' : 'Sign in with Feishu'}
      </a>
    </div>
  )
}
export const config = defineWidgetConfig({ zone: 'login.before' })
export default FeishuLogin
