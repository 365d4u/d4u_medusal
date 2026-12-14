import { Alert, Badge, Container, Skeleton, Text } from '@medusajs/ui'
import {
  formatMinorAmount,
  type OrderPage,
  type OrderTotalBucket,
} from '../../lib/order-center-api'

interface OrderCenterSummaryBarProps {
  page: OrderPage | null
  loading: boolean
}

function CurrencySummaryCard({ bucket }: { bucket: OrderTotalBucket }) {
  const code = bucket.currency_code.toUpperCase()
  return (
    <div className="rounded-lg border border-ui-border-base bg-ui-bg-subtle/40 p-4">
      <div className="mb-3 flex items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <Badge color="blue" size="2xsmall">
            {code}
          </Badge>
          <Text size="small" weight="plus" className="text-ui-fg-base tabular-nums">
            已核金额 {bucket.count} 单
          </Text>
        </div>
        <Text size="xsmall" className="text-ui-fg-muted">
          精度 {bucket.minor_digits} 位小数
        </Text>
      </div>

      <div className="grid grid-cols-2 gap-x-4 gap-y-2.5 sm:grid-cols-3 lg:grid-cols-6">
        <div>
          <Text size="xsmall" className="text-ui-fg-subtle">
            应收总额
          </Text>
          <Text size="small" weight="plus" className="mt-0.5 text-ui-fg-base tabular-nums">
            {formatMinorAmount(bucket.total_minor, bucket.currency_code, bucket.minor_digits)}
          </Text>
        </div>

        <div>
          <Text size="xsmall" className="text-ui-fg-subtle">
            净实收
          </Text>
          <Text size="small" weight="plus" className="mt-0.5 text-ui-fg-base tabular-nums">
            {formatMinorAmount(bucket.net_minor, bucket.currency_code, bucket.minor_digits)}
          </Text>
        </div>

        <div>
          <Text size="xsmall" className="text-ui-fg-subtle">
            待收余额
          </Text>
          <Text
            size="small"
            weight="plus"
            className={
              bucket.due_minor > 0
                ? 'mt-0.5 text-amber-700 tabular-nums'
                : 'mt-0.5 text-ui-fg-muted tabular-nums'
            }
          >
            {formatMinorAmount(bucket.due_minor, bucket.currency_code, bucket.minor_digits)}
          </Text>
        </div>

        <div>
          <Text size="xsmall" className="text-ui-fg-subtle">
            超收待退
          </Text>
          <Text
            size="small"
            weight="plus"
            className={
              bucket.overpaid_minor > 0
                ? 'mt-0.5 text-purple-700 tabular-nums'
                : 'mt-0.5 text-ui-fg-muted tabular-nums'
            }
          >
            {formatMinorAmount(bucket.overpaid_minor, bucket.currency_code, bucket.minor_digits)}
          </Text>
        </div>

        <div>
          <Text size="xsmall" className="text-ui-fg-subtle">
            累计已收
          </Text>
          <Text size="small" className="mt-0.5 text-ui-fg-subtle tabular-nums">
            {formatMinorAmount(bucket.captured_minor, bucket.currency_code, bucket.minor_digits)}
          </Text>
        </div>

        <div>
          <Text size="xsmall" className="text-ui-fg-subtle">
            累计实退
          </Text>
          <Text size="small" className="mt-0.5 text-ui-fg-subtle tabular-nums">
            {formatMinorAmount(bucket.refunded_minor, bucket.currency_code, bucket.minor_digits)}
          </Text>
        </div>
      </div>
    </div>
  )
}

export function OrderCenterSummaryBar({ page, loading }: OrderCenterSummaryBarProps) {
  if (loading && !page) {
    return (
      <Container className="p-4">
        <div className="grid grid-cols-1 gap-3 md:grid-cols-3">
          <Skeleton className="h-20 w-full" />
          <Skeleton className="h-20 w-full" />
          <Skeleton className="h-20 w-full" />
        </div>
      </Container>
    )
  }

  if (!page) return null

  return (
    <Container className="space-y-3 p-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2.5">
          <Text size="small" weight="plus" className="text-ui-fg-base">
            当前筛选权威汇总
          </Text>
          <Badge color="grey" size="2xsmall" className="tabular-nums">
            匹配总单数：{page.count}
          </Badge>
          <Badge
            color={page.unpriced_count > 0 ? 'orange' : 'green'}
            size="2xsmall"
            className="tabular-nums"
          >
            金额待核单数：{page.unpriced_count}
          </Badge>
        </div>
        <Text size="xsmall" className="text-ui-fg-muted">
          汇总由服务端按币种逐单计算差额后聚合，覆盖筛选后的全部页
        </Text>
      </div>

      {page.unpriced_count > 0 && (
        <Alert variant="warning">
          当前筛选结果中有 {page.unpriced_count} 笔订单权威金额无法核验（amounts = null），已自动排除在各币种汇总之外，绝不按 0 计入统计。请筛查待核风险原因后复核。
        </Alert>
      )}

      {page.totals.length === 0 ? (
        <div className="rounded-lg border border-dashed border-ui-border-base px-4 py-3 text-xs text-ui-fg-subtle">
          {page.count === 0
            ? '当前筛选条件下暂无订单。'
            : '当前筛选结果均为金额待核订单，暂无可聚合的币种统计。'}
        </div>
      ) : (
        <div className="space-y-2.5">
          {page.totals.map(bucket => (
            <CurrencySummaryCard
              key={`${bucket.currency_code}-${bucket.minor_digits}`}
              bucket={bucket}
            />
          ))}
        </div>
      )}
    </Container>
  )
}
