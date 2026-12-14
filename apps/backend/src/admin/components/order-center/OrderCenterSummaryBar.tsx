import { Alert, Badge, Container, Skeleton, Text } from '@medusajs/ui'
import { useAdminI18n } from '../../lib/admin-i18n'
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
  const { t, locale } = useAdminI18n()
  const code = bucket.currency_code.toUpperCase()
  return (
    <div className="rounded-lg border border-ui-border-base bg-ui-bg-subtle/40 p-4">
      <div className="mb-3 flex items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <Badge color="blue" size="2xsmall">
            {code}
          </Badge>
          <Text size="small" weight="plus" className="text-ui-fg-base tabular-nums">
            {t('d4u.orderCenter.summary.pricedOrdersCount', { count: bucket.count })}
          </Text>
        </div>
        <Text size="xsmall" className="text-ui-fg-muted">
          {t('d4u.orderCenter.summary.minorDigits', { digits: bucket.minor_digits })}
        </Text>
      </div>

      <div className="grid grid-cols-2 gap-x-4 gap-y-2.5 sm:grid-cols-3 lg:grid-cols-6">
        <div>
          <Text size="xsmall" className="text-ui-fg-subtle">
            {t('d4u.orderCenter.summary.totalReceivable')}
          </Text>
          <Text size="small" weight="plus" className="mt-0.5 text-ui-fg-base tabular-nums">
            {formatMinorAmount(bucket.total_minor, bucket.currency_code, bucket.minor_digits, undefined, locale)}
          </Text>
        </div>

        <div>
          <Text size="xsmall" className="text-ui-fg-subtle">
            {t('d4u.orderCenter.summary.netCaptured')}
          </Text>
          <Text size="small" weight="plus" className="mt-0.5 text-ui-fg-base tabular-nums">
            {formatMinorAmount(bucket.net_minor, bucket.currency_code, bucket.minor_digits, undefined, locale)}
          </Text>
        </div>

        <div>
          <Text size="xsmall" className="text-ui-fg-subtle">
            {t('d4u.orderCenter.summary.dueBalance')}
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
            {formatMinorAmount(bucket.due_minor, bucket.currency_code, bucket.minor_digits, undefined, locale)}
          </Text>
        </div>

        <div>
          <Text size="xsmall" className="text-ui-fg-subtle">
            {t('d4u.orderCenter.summary.overpaidRefund')}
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
            {formatMinorAmount(bucket.overpaid_minor, bucket.currency_code, bucket.minor_digits, undefined, locale)}
          </Text>
        </div>

        <div>
          <Text size="xsmall" className="text-ui-fg-subtle">
            {t('d4u.orderCenter.summary.totalCaptured')}
          </Text>
          <Text size="small" className="mt-0.5 text-ui-fg-subtle tabular-nums">
            {formatMinorAmount(bucket.captured_minor, bucket.currency_code, bucket.minor_digits, undefined, locale)}
          </Text>
        </div>

        <div>
          <Text size="xsmall" className="text-ui-fg-subtle">
            {t('d4u.orderCenter.summary.totalRefunded')}
          </Text>
          <Text size="small" className="mt-0.5 text-ui-fg-subtle tabular-nums">
            {formatMinorAmount(bucket.refunded_minor, bucket.currency_code, bucket.minor_digits, undefined, locale)}
          </Text>
        </div>
      </div>
    </div>
  )
}

export function OrderCenterSummaryBar({ page, loading }: OrderCenterSummaryBarProps) {
  const { t } = useAdminI18n()

  if (loading) {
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
            {t('d4u.orderCenter.summary.title')}
          </Text>
          <Badge color="grey" size="2xsmall" className="tabular-nums">
            {t('d4u.orderCenter.summary.matchedCount', { count: page.count })}
          </Badge>
          <Badge
            color={page.unpriced_count > 0 ? 'orange' : 'green'}
            size="2xsmall"
            className="tabular-nums"
          >
            {t('d4u.orderCenter.summary.unpricedCount', { count: page.unpriced_count })}
          </Badge>
        </div>
        <Text size="xsmall" className="text-ui-fg-muted">
          {t('d4u.orderCenter.summary.subtitle')}
        </Text>
      </div>

      {page.unpriced_count > 0 && (
        <Alert variant="warning">
          {t('d4u.orderCenter.summary.unpricedWarning', { count: page.unpriced_count })}
        </Alert>
      )}

      {page.totals.length === 0 ? (
        <div className="rounded-lg border border-dashed border-ui-border-base px-4 py-3 text-xs text-ui-fg-subtle">
          {page.count === 0
            ? t('d4u.orderCenter.summary.emptyNoOrders')
            : t('d4u.orderCenter.summary.emptyAllUnpriced')}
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
