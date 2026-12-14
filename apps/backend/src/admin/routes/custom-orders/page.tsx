import { StaffBoundary } from '../../lib/staff-boundary'
import { defineRouteConfig } from '@medusajs/admin-sdk'
import { useCallback, useEffect, useRef, useState } from 'react'
import {
  Alert,
  Badge,
  Button,
  Container,
  Heading,
  Skeleton,
  Tabs,
  Text,
} from '@medusajs/ui'
import { ArrowPath, ShieldCheck, Sparkles } from '@medusajs/icons'
import {
  customOrdersApi,
  formatMoney,
  getRoleLabel,
  type FinanceShortcutAction,
  type FinanceShortcutRequest,
  type WorkbenchContext,
} from '../../lib/custom-orders-api'
import { CsBillingTab } from '../../components/custom-orders/CsBillingTab'
import { OrdersFulfillmentTab } from '../../components/custom-orders/OrdersFulfillmentTab'
import { OrderDetailDrawer } from '../../components/custom-orders/OrderDetailDrawer'
import { FinanceOutboxTab } from '../../components/custom-orders/FinanceOutboxTab'

type WorkbenchTab = 'cs_billing' | 'fulfillment' | 'finance'

export default function CustomOrdersRoute() {
  return <StaffBoundary><CustomOrdersWorkbenchPage /></StaffBoundary>
}

function CustomOrdersWorkbenchPage() {
  const [context, setContext] = useState<WorkbenchContext | null>(null)
  const [loadingContext, setLoadingContext] = useState(true)
  const [contextError, setContextError] = useState<string | null>(null)

  const [activeTab, setActiveTab] = useState<WorkbenchTab>('cs_billing')
  const [selectedOrderId, setSelectedOrderId] = useState<string | null>(null)
  const [ordersRefreshToken, setOrdersRefreshToken] = useState(0)
  const [financeShortcut, setFinanceShortcut] = useState<FinanceShortcutRequest | null>(null)
  const contextReqSeqRef = useRef(0)
  const financeShortcutNonceRef = useRef(0)

  const handleOpenFinanceAction = useCallback(
    (action: FinanceShortcutAction, orderNo: string) => {
      const cleaned = orderNo.trim()
      if (!cleaned) return
      setSelectedOrderId(null)
      setActiveTab('finance')
      setFinanceShortcut({
        nonce: ++financeShortcutNonceRef.current,
        action,
        orderNo: cleaned,
      })
    },
    []
  )

  const handleConsumeFinanceShortcut = useCallback((nonce: number) => {
    setFinanceShortcut(prev => (prev && prev.nonce === nonce ? null : prev))
  }, [])

  const loadContext = useCallback(async () => {
    const seq = ++contextReqSeqRef.current
    setLoadingContext(true)
    setContextError(null)
    try {
      const ctx = await customOrdersApi.getContext()
      if (seq !== contextReqSeqRef.current) return
      setContext(ctx)
      if (!ctx.actor.can_finance && !ctx.actor.can_admin) {
        setActiveTab(prev => (prev === 'finance' ? 'cs_billing' : prev))
        setFinanceShortcut(null)
      }
    } catch (err) {
      if (seq !== contextReqSeqRef.current) return
      setContextError(err instanceof Error ? err.message : '无法加载定制工作台上下文')
    } finally {
      if (seq === contextReqSeqRef.current) {
        setLoadingContext(false)
      }
    }
  }, [])

  useEffect(() => {
    void loadContext()
  }, [loadContext])

  const canViewFinanceTab = Boolean(
    context && (context.actor.can_finance || context.actor.can_admin)
  )

  return (
    <div className="mx-auto flex w-full max-w-[1440px] flex-col gap-5 pb-10">
      {/* Top Workbench Header */}
      <Container className="p-5">
        <div className="flex flex-col gap-4 lg:flex-row lg:items-center lg:justify-between">
          <div>
            <div className="flex flex-wrap items-center gap-2.5">
              <Heading level="h1" className="text-xl font-semibold tracking-tight text-ui-fg-base">
                定制工作台 · Custom Orders
              </Heading>
              {context && (
                <Badge color={context.actor.is_superadmin ? 'purple' : 'blue'} size="2xsmall">
                  {getRoleLabel(context.actor.role, context.actor.is_superadmin)}
                </Badge>
              )}
            </div>
            <Text size="small" className="mt-1 text-ui-fg-subtle">
              非标定制珠宝全生命周期工作台：客服建单与组合支付发卡、四阶段履约门控跟单、财务原路退款与独立 Outbox 投递监控。
            </Text>
          </div>

          {context && (
            <div className="flex flex-wrap items-center gap-2 text-xs">
              <Badge color="green" size="2xsmall">
                <ShieldCheck className="mr-1 h-3.5 w-3.5" />
                默认实体 SKU：{context.default_sku}
              </Badge>
              <Badge color={context.ocean_policy.enabled ? 'orange' : 'grey'} size="2xsmall">
                Ocean 限额：
                {context.ocean_policy.enabled ? (
                  <span className="ml-0.5 tabular-nums">
                    {formatMoney(
                      context.ocean_policy.limit_cents,
                      context.ocean_policy.currency_code
                    )}
                  </span>
                ) : (
                  '未启用'
                )}
              </Badge>
              <Button
                type="button"
                size="small"
                variant="secondary"
                disabled={loadingContext}
                onClick={() => void loadContext()}
              >
                <ArrowPath />
                同步配置
              </Button>
            </div>
          )}
        </div>
      </Container>

      {/* Main Content */}
      {loadingContext && !context ? (
        <Container className="space-y-4 p-6">
          <Skeleton className="h-8 w-64" />
          <Skeleton className="h-24 w-full" />
          <Skeleton className="h-56 w-full" />
        </Container>
      ) : contextError || !context ? (
        <Container className="space-y-4 p-6">
          <Alert variant="error">
            {contextError || '无法获取当前员工权限上下文，请确认已分配 custom-orders 页面访问权限。'}
          </Alert>
          <div>
            <Button type="button" variant="secondary" onClick={() => void loadContext()}>
              <ArrowPath />
              重试加载
            </Button>
          </div>
        </Container>
      ) : (
        <Tabs value={activeTab} onValueChange={v => setActiveTab(v as WorkbenchTab)}>
          <Tabs.List className="mb-1 flex flex-wrap gap-1">
            <Tabs.Trigger value="cs_billing">客服建单 & 一键收款</Tabs.Trigger>
            <Tabs.Trigger value="fulfillment">定制单管理 & 跟单履约</Tabs.Trigger>
            {canViewFinanceTab && (
              <Tabs.Trigger value="finance">财务退款 & Outbox 监控</Tabs.Trigger>
            )}
          </Tabs.List>

          <Tabs.Content value="cs_billing" className="pt-4">
            <CsBillingTab
              context={context}
              refreshToken={ordersRefreshToken}
              onInspectOrder={id => setSelectedOrderId(id)}
            />
          </Tabs.Content>

          <Tabs.Content value="fulfillment" className="pt-4">
            <OrdersFulfillmentTab
              refreshToken={ordersRefreshToken}
              onSelectOrder={id => setSelectedOrderId(id)}
            />
          </Tabs.Content>

          {canViewFinanceTab && (
            <Tabs.Content value="finance" className="pt-4">
              <FinanceOutboxTab
                context={context}
                onInspectOrder={id => setSelectedOrderId(id)}
                onDataMutated={() => setOrdersRefreshToken(prev => prev + 1)}
                pendingShortcut={financeShortcut}
                onConsumeShortcut={handleConsumeFinanceShortcut}
              />
            </Tabs.Content>
          )}
        </Tabs>
      )}

      {/* Shared Lifecycle Order Detail Drawer */}
      {context && (
        <OrderDetailDrawer
          orderId={selectedOrderId}
          context={context}
          onClose={() => setSelectedOrderId(null)}
          onOrderChanged={() => setOrdersRefreshToken(prev => prev + 1)}
          onOpenFinanceAction={canViewFinanceTab ? handleOpenFinanceAction : undefined}
        />
      )}
    </div>
  )
}

export const config = defineRouteConfig({
  label: 'Custom Orders',
  icon: Sparkles,
})
