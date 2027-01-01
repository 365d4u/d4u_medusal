'use client'

import * as React from 'react'
import { toast } from 'sonner'
import {
  AlertTriangle,
  Check,
  Copy,
  CreditCard,
  Globe,
  RefreshCw,
  RotateCcw,
  Save,
  Shield,
} from 'lucide-react'
import { useAdminI18n } from '@/lib/i18n'
import { useStaffSession } from '@/lib/session-context'
import {
  formatPhase3Error,
  looksLikeMaskedSecret,
  phase3Api,
  type PaymentConnectionsResponse,
  type RedactedPaymentConnections,
} from '@/lib/phase3-api'
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import { Checkbox } from '@/components/ui/checkbox'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import { Skeleton } from '@/components/ui/skeleton'

type LoadStatus = 'idle' | 'loading' | 'loaded' | 'error'

export function PaymentGatewaysPanel() {
  const { locale, t } = useAdminI18n()
  const localeRef = React.useRef(locale)
  localeRef.current = locale
  const { permissions } = useStaffSession()

  const canWritePayments = permissions.isSuperAdmin || permissions.canAccessFinance

  const [connectionsStatus, setConnectionsStatus] = React.useState<LoadStatus>('idle')
  const [connectionsLoadErrorObj, setConnectionsLoadErrorObj] = React.useState<unknown>(null)
  const [connectionsActionError, setConnectionsActionError] = React.useState<string | null>(null)
  const [connectionsMeta, setConnectionsMeta] = React.useState<PaymentConnectionsResponse | null>(
    null
  )
  const [connectionsForm, setConnectionsForm] = React.useState<RedactedPaymentConnections | null>(
    null
  )
  const [replaceSecretFlags, setReplaceSecretFlags] = React.useState({
    paypal: false,
    ocean: false,
    applepay: false,
  })
  const [connectionsDirty, setConnectionsDirty] = React.useState(false)
  const [connectionsSaving, setConnectionsSaving] = React.useState(false)
  const [copiedWebhook, setCopiedWebhook] = React.useState<string | null>(null)

  const connectionsSeqRef = React.useRef(0)

  const loadConnections = React.useCallback(async () => {
    const seq = ++connectionsSeqRef.current
    setConnectionsStatus('loading')
    setConnectionsLoadErrorObj(null)
    setConnectionsActionError(null)
    try {
      const res = await phase3Api.getPaymentConnections()
      if (seq !== connectionsSeqRef.current) return
      setConnectionsMeta(res)
      setConnectionsForm({
        ...res.connections,
        paypal: { ...res.connections.paypal, client_secret: '' },
        ocean: { ...res.connections.ocean, secure_code: '' },
        applepay: { ...res.connections.applepay, secure_code: '' },
      })
      setReplaceSecretFlags({ paypal: false, ocean: false, applepay: false })
      setConnectionsDirty(false)
      setConnectionsStatus('loaded')
    } catch (err) {
      if (seq !== connectionsSeqRef.current) return
      setConnectionsMeta(null)
      setConnectionsForm(null)
      setConnectionsDirty(false)
      setConnectionsLoadErrorObj(err)
      setConnectionsStatus('error')
    }
  }, [])

  React.useEffect(() => {
    if (connectionsStatus === 'idle') {
      void loadConnections()
    }
  }, [connectionsStatus, loadConnections])

  const canWriteConnections =
    canWritePayments && connectionsStatus === 'loaded' && connectionsMeta?.can_edit === true

  const handleSaveConnections = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!canWriteConnections || !connectionsForm || connectionsSaving) return
    setConnectionsActionError(null)

    const paypalSecret = replaceSecretFlags.paypal
      ? (connectionsForm.paypal.client_secret ?? '').trim()
      : ''
    const oceanSecret = replaceSecretFlags.ocean
      ? (connectionsForm.ocean.secure_code ?? '').trim()
      : ''
    const appleSecret = replaceSecretFlags.applepay
      ? (connectionsForm.applepay.secure_code ?? '').trim()
      : ''

    if (
      (paypalSecret && looksLikeMaskedSecret(paypalSecret)) ||
      (oceanSecret && looksLikeMaskedSecret(oceanSecret)) ||
      (appleSecret && looksLikeMaskedSecret(appleSecret))
    ) {
      setConnectionsActionError(
        t(
          '检测到您粘贴的密钥包含疑似掩码占位符（如 **** 或 ••••），已拦截保存以防覆盖真实密钥。请粘贴完整真实密钥，或取消勾选「替换密钥」。',
          'Detected mask-like characters (e.g. **** or ••••) in a secret field. Save blocked to prevent overwriting real credentials.'
        )
      )
      return
    }

    const payload: Record<string, unknown> = {
      revision: connectionsForm.revision,
      paypal: {
        enabled: connectionsForm.paypal.enabled,
        environment: connectionsForm.paypal.environment,
        app_name: connectionsForm.paypal.app_name,
        client_id: connectionsForm.paypal.client_id,
        webhook_id: connectionsForm.paypal.webhook_id,
        ...(replaceSecretFlags.paypal && paypalSecret ? { client_secret: paypalSecret } : {}),
      },
      ocean: {
        enabled: connectionsForm.ocean.enabled,
        environment: connectionsForm.ocean.environment,
        account: connectionsForm.ocean.account,
        terminal: connectionsForm.ocean.terminal,
        public_key: connectionsForm.ocean.public_key,
        ...(replaceSecretFlags.ocean && oceanSecret ? { secure_code: oceanSecret } : {}),
      },
      applepay: {
        enabled: connectionsForm.applepay.enabled,
        terminal: connectionsForm.applepay.terminal,
        ...(replaceSecretFlags.applepay && appleSecret ? { secure_code: appleSecret } : {}),
      },
    }

    setConnectionsSaving(true)
    try {
      const res = await phase3Api.savePaymentConnections(payload)
      setConnectionsMeta(prev => (prev ? { ...prev, connections: res.connections } : prev))
      setConnectionsForm({
        ...res.connections,
        paypal: { ...res.connections.paypal, client_secret: '' },
        ocean: { ...res.connections.ocean, secure_code: '' },
        applepay: { ...res.connections.applepay, secure_code: '' },
      })
      setReplaceSecretFlags({ paypal: false, ocean: false, applepay: false })
      setConnectionsDirty(false)
      toast.success(t('支付网关连接配置已更新', 'Payment gateway connections saved'))
    } catch (err) {
      setConnectionsActionError(formatPhase3Error(err, localeRef.current))
    } finally {
      setConnectionsSaving(false)
    }
  }

  const handleCopyWebhook = async (key: string, val: string) => {
    if (!val) return
    try {
      await navigator.clipboard?.writeText(val)
      setCopiedWebhook(key)
      toast.success(t('已复制回调地址', 'Copied webhook URL'))
      setTimeout(() => setCopiedWebhook(prev => (prev === key ? null : prev)), 1500)
    } catch {
      // ignore clipboard errors
    }
  }

  return (
    <div className="space-y-4" data-testid="store-section-connections">
      {connectionsStatus === 'error' && (
        <Alert variant="destructive" data-testid="store-connections-load-error">
          <AlertTriangle className="h-4 w-4" />
          <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
            <div>
              <AlertTitle>{t('支付网关凭据加载失败', 'Failed to load payment connections')}</AlertTitle>
              <AlertDescription>
                {connectionsLoadErrorObj ? formatPhase3Error(connectionsLoadErrorObj, locale) : ''}
              </AlertDescription>
            </div>
            <Button
              type="button"
              size="sm"
              variant="outline"
              className="bg-background shrink-0"
              onClick={() => void loadConnections()}
              data-testid="store-connections-retry-btn"
            >
              <RefreshCw className="h-3.5 w-3.5" />
              {t('重试', 'Retry')}
            </Button>
          </div>
        </Alert>
      )}

      {connectionsActionError && (
        <Alert variant="destructive" data-testid="store-connections-error">
          <AlertTriangle className="h-4 w-4" />
          <AlertDescription>{connectionsActionError}</AlertDescription>
        </Alert>
      )}

      {connectionsStatus === 'loading' || connectionsStatus === 'idle' ? (
        <Card className="border-[#E5E2DC] bg-[#FFFFFF] dark:border-zinc-800 dark:bg-zinc-950">
          <CardContent className="space-y-3 pt-6">
            <Skeleton className="h-10 w-full" />
            <Skeleton className="h-28 w-full" />
          </CardContent>
        </Card>
      ) : connectionsStatus === 'loaded' && connectionsForm && connectionsMeta ? (
        <form onSubmit={handleSaveConnections} className="space-y-4">
          {!canWriteConnections && (
            <Alert variant="warning">
              <Shield className="h-4 w-4" />
              <AlertDescription>
                {t('仅只读查看，修改需财务或超管权限。', 'Read-only; requires Finance or Superadmin.')}
              </AlertDescription>
            </Alert>
          )}

          <div className="grid grid-cols-1 gap-4 xl:grid-cols-3">
            {/* PayPal */}
            <Card className="border-[#E5E2DC] bg-[#FFFFFF] dark:border-zinc-800 dark:bg-zinc-950">
              <CardHeader className="pb-3">
                <div className="flex items-center justify-between gap-2">
                  <CardTitle className="flex items-center gap-1.5 text-sm">
                    <Globe className="h-4 w-4" />
                    PayPal
                  </CardTitle>
                  <Badge variant={connectionsForm.paypal.enabled ? 'success' : 'muted'}>
                    {connectionsForm.paypal.enabled ? t('已启用', 'Enabled') : t('停用', 'Off')}
                  </Badge>
                </div>
              </CardHeader>
              <CardContent className="space-y-3 text-xs">
                <label className="flex items-center gap-2 cursor-pointer">
                  <Checkbox
                    checked={connectionsForm.paypal.enabled}
                    disabled={!canWriteConnections || connectionsSaving}
                    onCheckedChange={checked => {
                      setConnectionsForm(prev =>
                        prev ? { ...prev, paypal: { ...prev.paypal, enabled: checked === true } } : prev
                      )
                      setConnectionsDirty(true)
                    }}
                  />
                  <span>{t('启用 PayPal 通道', 'Enable PayPal')}</span>
                </label>

                <div className="space-y-1">
                  <Label className="text-xs text-muted-foreground">{t('运行环境', 'Environment')}</Label>
                  <Select
                    value={connectionsForm.paypal.environment}
                    disabled={!canWriteConnections || connectionsSaving}
                    onValueChange={val => {
                      setConnectionsForm(prev =>
                        prev
                          ? {
                              ...prev,
                              paypal: {
                                ...prev.paypal,
                                environment: val as 'sandbox' | 'production',
                              },
                            }
                          : prev
                      )
                      setConnectionsDirty(true)
                    }}
                  >
                    <SelectTrigger>
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="sandbox">Sandbox</SelectItem>
                      <SelectItem value="production">Production</SelectItem>
                    </SelectContent>
                  </Select>
                </div>

                <div className="space-y-1">
                  <Label className="text-xs text-muted-foreground">Client ID</Label>
                  <Input
                    value={connectionsForm.paypal.client_id}
                    disabled={!canWriteConnections || connectionsSaving}
                    onChange={e => {
                      const v = e.target.value
                      setConnectionsForm(prev =>
                        prev ? { ...prev, paypal: { ...prev.paypal, client_id: v } } : prev
                      )
                      setConnectionsDirty(true)
                    }}
                  />
                </div>

                <div className="space-y-1.5 rounded-md border border-[#E5E2DC] bg-[#F7F6F3]/60 p-2.5 dark:border-zinc-800 dark:bg-zinc-900/50">
                  <div className="flex items-center justify-between gap-2">
                    <Label className="text-xs text-muted-foreground">Client Secret</Label>
                    <Badge
                      variant={connectionsForm.paypal.client_secret_configured ? 'success' : 'muted'}
                    >
                      {connectionsForm.paypal.client_secret_configured
                        ? t('已安全存储', 'Stored')
                        : t('未配置', 'Not set')}
                    </Badge>
                  </div>
                  <label className="flex items-center gap-2 cursor-pointer">
                    <Checkbox
                      checked={replaceSecretFlags.paypal}
                      disabled={!canWriteConnections || connectionsSaving}
                      onCheckedChange={checked => {
                        const on = checked === true
                        setReplaceSecretFlags(prev => ({ ...prev, paypal: on }))
                        if (!on) {
                          setConnectionsForm(prev =>
                            prev ? { ...prev, paypal: { ...prev.paypal, client_secret: '' } } : prev
                          )
                        }
                        setConnectionsDirty(true)
                      }}
                      data-testid="conn-paypal-replace-secret"
                    />
                    <span>{t('显式替换密钥', 'Replace secret')}</span>
                  </label>
                  {replaceSecretFlags.paypal && (
                    <Input
                      type="password"
                      value={connectionsForm.paypal.client_secret ?? ''}
                      disabled={!canWriteConnections || connectionsSaving}
                      placeholder={t('输入新的完整 Client Secret', 'Enter new Client Secret')}
                      onChange={e => {
                        const v = e.target.value
                        setConnectionsForm(prev =>
                          prev ? { ...prev, paypal: { ...prev.paypal, client_secret: v } } : prev
                        )
                        setConnectionsDirty(true)
                        setConnectionsActionError(null)
                      }}
                      data-testid="conn-paypal-secret-input"
                    />
                  )}
                </div>

                <div className="space-y-1">
                  <Label className="text-xs text-muted-foreground">Webhook ID</Label>
                  <Input
                    value={connectionsForm.paypal.webhook_id}
                    disabled={!canWriteConnections || connectionsSaving}
                    onChange={e => {
                      const v = e.target.value
                      setConnectionsForm(prev =>
                        prev ? { ...prev, paypal: { ...prev.paypal, webhook_id: v } } : prev
                      )
                      setConnectionsDirty(true)
                    }}
                  />
                </div>
              </CardContent>
            </Card>

            {/* Oceanpayment */}
            <Card className="border-[#E5E2DC] bg-[#FFFFFF] dark:border-zinc-800 dark:bg-zinc-950">
              <CardHeader className="pb-3">
                <div className="flex items-center justify-between gap-2">
                  <CardTitle className="flex items-center gap-1.5 text-sm">
                    <CreditCard className="h-4 w-4" />
                    Oceanpayment
                  </CardTitle>
                  <Badge variant={connectionsForm.ocean.enabled ? 'success' : 'muted'}>
                    {connectionsForm.ocean.enabled ? t('已启用', 'Enabled') : t('停用', 'Off')}
                  </Badge>
                </div>
              </CardHeader>
              <CardContent className="space-y-3 text-xs">
                <label className="flex items-center gap-2 cursor-pointer">
                  <Checkbox
                    checked={connectionsForm.ocean.enabled}
                    disabled={!canWriteConnections || connectionsSaving}
                    onCheckedChange={checked => {
                      setConnectionsForm(prev =>
                        prev ? { ...prev, ocean: { ...prev.ocean, enabled: checked === true } } : prev
                      )
                      setConnectionsDirty(true)
                    }}
                  />
                  <span>{t('启用信用卡通道', 'Enable Credit Card')}</span>
                </label>

                <div className="space-y-1">
                  <Label className="text-xs text-muted-foreground">{t('运行环境', 'Environment')}</Label>
                  <Select
                    value={connectionsForm.ocean.environment}
                    disabled={!canWriteConnections || connectionsSaving}
                    onValueChange={val => {
                      setConnectionsForm(prev =>
                        prev
                          ? {
                              ...prev,
                              ocean: {
                                ...prev.ocean,
                                environment: val as 'sandbox' | 'production',
                              },
                            }
                          : prev
                      )
                      setConnectionsDirty(true)
                    }}
                  >
                    <SelectTrigger>
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="sandbox">Sandbox</SelectItem>
                      <SelectItem value="production">Production</SelectItem>
                    </SelectContent>
                  </Select>
                </div>

                <div className="space-y-1">
                  <Label className="text-xs text-muted-foreground">Account</Label>
                  <Input
                    value={connectionsForm.ocean.account}
                    disabled={!canWriteConnections || connectionsSaving}
                    onChange={e => {
                      const v = e.target.value
                      setConnectionsForm(prev =>
                        prev ? { ...prev, ocean: { ...prev.ocean, account: v } } : prev
                      )
                      setConnectionsDirty(true)
                    }}
                  />
                </div>

                <div className="space-y-1">
                  <Label className="text-xs text-muted-foreground">Terminal</Label>
                  <Input
                    value={connectionsForm.ocean.terminal}
                    disabled={!canWriteConnections || connectionsSaving}
                    onChange={e => {
                      const v = e.target.value
                      setConnectionsForm(prev =>
                        prev ? { ...prev, ocean: { ...prev.ocean, terminal: v } } : prev
                      )
                      setConnectionsDirty(true)
                    }}
                  />
                </div>

                <div className="space-y-1.5 rounded-md border border-[#E5E2DC] bg-[#F7F6F3]/60 p-2.5 dark:border-zinc-800 dark:bg-zinc-900/50">
                  <div className="flex items-center justify-between gap-2">
                    <Label className="text-xs text-muted-foreground">Secure Code</Label>
                    <Badge
                      variant={connectionsForm.ocean.secure_code_configured ? 'success' : 'muted'}
                    >
                      {connectionsForm.ocean.secure_code_configured
                        ? t('已安全存储', 'Stored')
                        : t('未配置', 'Not set')}
                    </Badge>
                  </div>
                  <label className="flex items-center gap-2 cursor-pointer">
                    <Checkbox
                      checked={replaceSecretFlags.ocean}
                      disabled={!canWriteConnections || connectionsSaving}
                      onCheckedChange={checked => {
                        const on = checked === true
                        setReplaceSecretFlags(prev => ({ ...prev, ocean: on }))
                        if (!on) {
                          setConnectionsForm(prev =>
                            prev ? { ...prev, ocean: { ...prev.ocean, secure_code: '' } } : prev
                          )
                        }
                        setConnectionsDirty(true)
                      }}
                    />
                    <span>{t('显式替换密钥', 'Replace secret')}</span>
                  </label>
                  {replaceSecretFlags.ocean && (
                    <Input
                      type="password"
                      value={connectionsForm.ocean.secure_code ?? ''}
                      disabled={!canWriteConnections || connectionsSaving}
                      placeholder={t('输入新的完整 Secure Code', 'Enter new Secure Code')}
                      onChange={e => {
                        const v = e.target.value
                        setConnectionsForm(prev =>
                          prev ? { ...prev, ocean: { ...prev.ocean, secure_code: v } } : prev
                        )
                        setConnectionsDirty(true)
                        setConnectionsActionError(null)
                      }}
                    />
                  )}
                </div>
              </CardContent>
            </Card>

            {/* Apple Pay */}
            <Card className="border-[#E5E2DC] bg-[#FFFFFF] dark:border-zinc-800 dark:bg-zinc-950">
              <CardHeader className="pb-3">
                <div className="flex items-center justify-between gap-2">
                  <CardTitle className="flex items-center gap-1.5 text-sm">
                    <Shield className="h-4 w-4" />
                    Apple Pay
                  </CardTitle>
                  <Badge variant={connectionsForm.applepay.enabled ? 'success' : 'muted'}>
                    {connectionsForm.applepay.enabled ? t('已启用', 'Enabled') : t('停用', 'Off')}
                  </Badge>
                </div>
              </CardHeader>
              <CardContent className="space-y-3 text-xs">
                <label className="flex items-center gap-2 cursor-pointer">
                  <Checkbox
                    checked={connectionsForm.applepay.enabled}
                    disabled={!canWriteConnections || connectionsSaving}
                    onCheckedChange={checked => {
                      setConnectionsForm(prev =>
                        prev
                          ? { ...prev, applepay: { ...prev.applepay, enabled: checked === true } }
                          : prev
                      )
                      setConnectionsDirty(true)
                    }}
                  />
                  <span>{t('启用 Apple Pay', 'Enable Apple Pay')}</span>
                </label>

                <div className="rounded-md border border-[#E5E2DC] bg-[#F7F6F3]/60 px-3 py-2 text-[11px] text-muted-foreground dark:border-zinc-800 dark:bg-zinc-900/50">
                  {t('复用 Oceanpayment 商户号与环境：', 'Inherits Oceanpayment account & env: ')}
                  <span className="font-mono text-foreground">
                    {connectionsForm.ocean.account || '—'} ({connectionsForm.ocean.environment})
                  </span>
                </div>

                <div className="space-y-1">
                  <Label className="text-xs text-muted-foreground">Apple Pay Terminal</Label>
                  <Input
                    value={connectionsForm.applepay.terminal}
                    disabled={!canWriteConnections || connectionsSaving}
                    onChange={e => {
                      const v = e.target.value
                      setConnectionsForm(prev =>
                        prev ? { ...prev, applepay: { ...prev.applepay, terminal: v } } : prev
                      )
                      setConnectionsDirty(true)
                    }}
                  />
                </div>

                <div className="space-y-1.5 rounded-md border border-[#E5E2DC] bg-[#F7F6F3]/60 p-2.5 dark:border-zinc-800 dark:bg-zinc-900/50">
                  <div className="flex items-center justify-between gap-2">
                    <Label className="text-xs text-muted-foreground">Secure Code</Label>
                    <Badge
                      variant={connectionsForm.applepay.secure_code_configured ? 'success' : 'muted'}
                    >
                      {connectionsForm.applepay.secure_code_configured
                        ? t('已安全存储', 'Stored')
                        : t('未配置', 'Not set')}
                    </Badge>
                  </div>
                  <label className="flex items-center gap-2 cursor-pointer">
                    <Checkbox
                      checked={replaceSecretFlags.applepay}
                      disabled={!canWriteConnections || connectionsSaving}
                      onCheckedChange={checked => {
                        const on = checked === true
                        setReplaceSecretFlags(prev => ({ ...prev, applepay: on }))
                        if (!on) {
                          setConnectionsForm(prev =>
                            prev ? { ...prev, applepay: { ...prev.applepay, secure_code: '' } } : prev
                          )
                        }
                        setConnectionsDirty(true)
                      }}
                    />
                    <span>{t('显式替换密钥', 'Replace secret')}</span>
                  </label>
                  {replaceSecretFlags.applepay && (
                    <Input
                      type="password"
                      value={connectionsForm.applepay.secure_code ?? ''}
                      disabled={!canWriteConnections || connectionsSaving}
                      placeholder={t('输入新的完整 Secure Code', 'Enter new Secure Code')}
                      onChange={e => {
                        const v = e.target.value
                        setConnectionsForm(prev =>
                          prev ? { ...prev, applepay: { ...prev.applepay, secure_code: v } } : prev
                        )
                        setConnectionsDirty(true)
                        setConnectionsActionError(null)
                      }}
                    />
                  )}
                </div>
              </CardContent>
            </Card>
          </div>

          {/* Webhook Callback Reference */}
          <Card className="border-[#E5E2DC] bg-[#FFFFFF] dark:border-zinc-800 dark:bg-zinc-950">
            <CardHeader className="pb-2">
              <CardTitle className="text-sm">
                {t('支付通知回调地址参考', 'Payment Callback URLs')}
              </CardTitle>
            </CardHeader>
            <CardContent className="space-y-2.5 text-xs">
              {(
                [
                  { key: 'paypal', label: 'PayPal Callback', url: connectionsMeta.webhooks.paypal },
                  { key: 'ocean', label: 'Oceanpayment Callback', url: connectionsMeta.webhooks.ocean },
                ] as const
              ).map(row => (
                <div key={row.key} className="flex flex-wrap items-center gap-2">
                  <span className="w-40 text-muted-foreground">{row.label}</span>
                  <Input
                    readOnly
                    value={row.url}
                    className="flex-1 font-mono text-xs bg-[#F7F6F3]/60 dark:bg-zinc-900/50"
                  />
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    onClick={() => void handleCopyWebhook(row.key, row.url)}
                  >
                    {copiedWebhook === row.key ? (
                      <Check className="h-3.5 w-3.5 text-emerald-600" />
                    ) : (
                      <Copy className="h-3.5 w-3.5" />
                    )}
                    {copiedWebhook === row.key ? t('已复制', 'Copied') : t('复制', 'Copy')}
                  </Button>
                </div>
              ))}
            </CardContent>
          </Card>

          <div className="flex items-center justify-end gap-2">
            <Button
              type="button"
              size="sm"
              variant="outline"
              disabled={!canWriteConnections || !connectionsDirty || connectionsSaving}
              onClick={() => void loadConnections()}
              data-testid="store-connections-reset-btn"
            >
              <RotateCcw className="h-3.5 w-3.5" />
              {t('重置', 'Reset')}
            </Button>
            <Button
              type="submit"
              size="sm"
              disabled={!canWriteConnections || connectionsSaving}
              data-testid="store-connections-save-btn"
            >
              <Save className="h-3.5 w-3.5" />
              {connectionsSaving
                ? t('保存中...', 'Saving...')
                : t('保存网关凭据', 'Save Credentials')}
            </Button>
          </div>
        </form>
      ) : null}
    </div>
  )
}
