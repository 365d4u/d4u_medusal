'use client'

import * as React from 'react'
import Link from 'next/link'
import {
  AlertTriangle,
  Code2,
  Eye,
  Mail,
  RefreshCw,
  Search,
  X,
} from 'lucide-react'
import { formatDateTime } from '@/lib/format'
import { useAdminI18n } from '@/lib/i18n'
import {
  EMAIL_LOG_STATES,
  formatPhase3Error,
  phase3Api,
  translateEmailState,
  translateEmailType,
  type EmailLogEntry,
} from '@/lib/phase3-api'
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { Badge, type BadgeProps } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Card, CardContent } from '@/components/ui/card'
import { Input } from '@/components/ui/input'
import { ScrollArea } from '@/components/ui/scroll-area'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from '@/components/ui/sheet'
import { Skeleton } from '@/components/ui/skeleton'
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table'

const PAGE_LIMIT = 25

function emailStateVariant(state: string): BadgeProps['variant'] {
  switch (state) {
    case 'sent':
      return 'success'
    case 'pending':
    case 'retry':
      return 'warning'
    case 'sending':
      return 'info'
    case 'failed':
      return 'destructive'
    default:
      return 'muted'
  }
}

export function EmailLogPanel() {
  const { locale, t } = useAdminI18n()

  const [queryInput, setQueryInput] = React.useState('')
  const [appliedQuery, setAppliedQuery] = React.useState('')
  const [stateFilter, setStateFilter] = React.useState('')
  const [offset, setOffset] = React.useState(0)

  const [emails, setEmails] = React.useState<EmailLogEntry[]>([])
  const [count, setCount] = React.useState<number>(0)
  const [loading, setLoading] = React.useState(true)
  const [error, setError] = React.useState<string | null>(null)

  const [selectedEmail, setSelectedEmail] = React.useState<EmailLogEntry | null>(null)
  const [showRawHtml, setShowRawHtml] = React.useState(false)

  const reqSeqRef = React.useRef(0)

  const loadLogs = React.useCallback(async () => {
    const seq = ++reqSeqRef.current
    setLoading(true)
    setError(null)
    try {
      const res = await phase3Api.listEmailLogs({
        q: appliedQuery || undefined,
        state: stateFilter || undefined,
        limit: PAGE_LIMIT,
        offset,
      })
      if (seq !== reqSeqRef.current) return
      setEmails(res.emails || [])
      setCount(typeof res.count === 'number' ? res.count : 0)
    } catch (err) {
      if (seq !== reqSeqRef.current) return
      setEmails([])
      setError(formatPhase3Error(err, locale))
    } finally {
      if (seq === reqSeqRef.current) setLoading(false)
    }
  }, [appliedQuery, stateFilter, offset, locale])

  React.useEffect(() => {
    void loadLogs()
  }, [loadLogs])

  const handleSearchSubmit = (e: React.FormEvent) => {
    e.preventDefault()
    setOffset(0)
    setAppliedQuery(queryInput.trim())
  }

  return (
    <div className="space-y-4" data-testid="email-log-panel">
      {/* Error Alert */}
      {error && (
        <Alert variant="destructive" data-testid="email-log-error">
          <AlertTriangle className="h-4 w-4" />
          <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
            <div>
              <AlertTitle>{t('加载邮件日志失败', 'Failed to load email logs')}</AlertTitle>
              <AlertDescription>{error}</AlertDescription>
            </div>
            <Button
              type="button"
              size="sm"
              variant="outline"
              className="bg-background shrink-0"
              onClick={() => void loadLogs()}
            >
              <RefreshCw className="h-3.5 w-3.5" />
              {t('重试', 'Retry')}
            </Button>
          </div>
        </Alert>
      )}

      {/* Search & Filter Toolbar */}
      <Card>
        <CardContent className="pt-5">
          <form
            onSubmit={handleSearchSubmit}
            className="flex flex-col gap-3 md:flex-row md:items-center md:justify-between"
          >
            <div className="flex flex-1 flex-wrap items-center gap-2.5">
              <div className="relative min-w-[220px] max-w-md flex-1">
                <Search className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-muted-foreground" />
                <Input
                  value={queryInput}
                  onChange={e => setQueryInput(e.target.value)}
                  placeholder={t('搜索收件人邮箱、订单号或邮件主题...', 'Search recipient, order #, or subject...')}
                  className="pl-8"
                  data-testid="email-log-search-input"
                />
              </div>

              <div className="w-full sm:w-44">
                <Select
                  value={stateFilter || 'all'}
                  onValueChange={val => {
                    setStateFilter(val === 'all' ? '' : val)
                    setOffset(0)
                  }}
                >
                  <SelectTrigger data-testid="email-log-state-select">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="all">{t('全部发送状态', 'All States')}</SelectItem>
                    {EMAIL_LOG_STATES.map(st => (
                      <SelectItem key={st} value={st}>
                        {translateEmailState(st, locale)}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>

              <Button type="submit" size="sm" variant="outline" data-testid="email-log-search-btn">
                {t('检索', 'Search')}
              </Button>

              {(appliedQuery || stateFilter) && (
                <Button
                  type="button"
                  size="sm"
                  variant="ghost"
                  onClick={() => {
                    setQueryInput('')
                    setAppliedQuery('')
                    setStateFilter('')
                    setOffset(0)
                  }}
                >
                  <X className="h-3.5 w-3.5" />
                  {t('重置', 'Reset')}
                </Button>
              )}
            </div>

            <Button
              type="button"
              size="sm"
              variant="outline"
              disabled={loading}
              onClick={() => void loadLogs()}
              data-testid="email-log-refresh-btn"
            >
              <RefreshCw className={loading ? 'h-3.5 w-3.5 animate-spin' : 'h-3.5 w-3.5'} />
              {t('刷新', 'Refresh')}
            </Button>
          </form>
        </CardContent>
      </Card>

      {/* Email Log Table */}
      <Card className="overflow-hidden">
        {loading && emails.length === 0 ? (
          <CardContent className="space-y-2.5 pt-6">
            <Skeleton className="h-10 w-full" />
            <Skeleton className="h-10 w-full" />
            <Skeleton className="h-10 w-full" />
          </CardContent>
        ) : emails.length === 0 ? (
          <CardContent className="py-12 text-center text-sm text-muted-foreground">
            {t('当前筛选条件下暂无邮件发送记录。', 'No outbound email logs match your filters.')}
          </CardContent>
        ) : (
          <Table data-testid="email-log-table">
            <TableHeader>
              <TableRow>
                <TableHead>{t('创建时间', 'Created At')}</TableHead>
                <TableHead>{t('邮件类型', 'Type')}</TableHead>
                <TableHead>{t('关联订单', 'Order')}</TableHead>
                <TableHead>{t('收件人', 'Recipient')}</TableHead>
                <TableHead>{t('邮件主题', 'Subject')}</TableHead>
                <TableHead>{t('投递状态', 'Status')}</TableHead>
                <TableHead className="text-right">{t('尝试次数', 'Attempts')}</TableHead>
                <TableHead className="text-right">{t('操作', 'Action')}</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {emails.map(entry => (
                <TableRow
                  key={entry.id}
                  className="cursor-pointer"
                  onClick={() => {
                    setSelectedEmail(entry)
                    setShowRawHtml(false)
                  }}
                  data-testid={`email-log-row-${entry.id}`}
                >
                  <TableCell className="whitespace-nowrap font-mono text-xs text-muted-foreground tabular-nums">
                    {formatDateTime(entry.created_at, locale)}
                  </TableCell>
                  <TableCell>
                    <div className="flex flex-col gap-1">
                      <span className="text-xs font-medium text-foreground">
                        {translateEmailType(entry.type, locale)}
                      </span>
                      {entry.channel && (
                        <Badge variant="muted" className="w-fit font-mono text-[10px]">
                          {entry.channel}
                        </Badge>
                      )}
                    </div>
                  </TableCell>
                  <TableCell className="whitespace-nowrap">
                    {entry.order_id ? (
                      <Link
                        href={`/orders?q=${encodeURIComponent(String(entry.order_number || entry.order_id))}`}
                        onClick={e => e.stopPropagation()}
                        className="font-mono text-xs font-medium text-blue-700 underline underline-offset-2 hover:text-blue-900"
                      >
                        #{entry.order_number || entry.order_id}
                      </Link>
                    ) : entry.order_number ? (
                      <span className="font-mono text-xs text-foreground">#{entry.order_number}</span>
                    ) : (
                      <span className="text-xs text-muted-foreground">—</span>
                    )}
                  </TableCell>
                  <TableCell>
                    <span
                      className="block max-w-[190px] truncate text-xs text-foreground"
                      title={entry.recipient}
                    >
                      {entry.recipient || '—'}
                    </span>
                  </TableCell>
                  <TableCell>
                    <span
                      className="block max-w-[240px] truncate text-xs text-foreground"
                      title={entry.mail?.subject || ''}
                    >
                      {entry.mail?.subject || '—'}
                    </span>
                  </TableCell>
                  <TableCell>
                    <div className="flex flex-col gap-1">
                      <Badge variant={emailStateVariant(entry.state)} className="w-fit">
                        {translateEmailState(entry.state, locale)}
                      </Badge>
                      {entry.last_error && (
                        <span
                          className="max-w-[180px] truncate text-[11px] text-red-600"
                          title={entry.last_error}
                        >
                          {entry.last_error}
                        </span>
                      )}
                    </div>
                  </TableCell>
                  <TableCell className="text-right text-xs text-muted-foreground tabular-nums">
                    {entry.attempts ?? 0}
                  </TableCell>
                  <TableCell className="text-right whitespace-nowrap">
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      onClick={e => {
                        e.stopPropagation()
                        setSelectedEmail(entry)
                        setShowRawHtml(false)
                      }}
                      data-testid={`email-log-view-${entry.id}`}
                    >
                      <Eye className="h-3.5 w-3.5" />
                      {t('详情', 'View')}
                    </Button>
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        )}

        {/* Pagination Footer */}
        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border px-4 py-3 text-xs text-muted-foreground">
          <span className="tabular-nums">
            {t(`共 ${count} 封邮件日志`, `${count} email log entries`)}
          </span>
          <div className="flex items-center gap-2">
            <Button
              type="button"
              size="sm"
              variant="outline"
              disabled={offset === 0 || loading}
              onClick={() => setOffset(Math.max(0, offset - PAGE_LIMIT))}
            >
              {t('上一页', 'Previous')}
            </Button>
            <Button
              type="button"
              size="sm"
              variant="outline"
              disabled={offset + PAGE_LIMIT >= count || loading}
              onClick={() => setOffset(offset + PAGE_LIMIT)}
            >
              {t('下一页', 'Next')}
            </Button>
          </div>
        </div>
      </Card>

      {/* Email Detail & Preview Sheet */}
      <Sheet
        open={Boolean(selectedEmail)}
        onOpenChange={open => {
          if (!open) setSelectedEmail(null)
        }}
      >
        <SheetContent
          side="right"
          className="w-full sm:max-w-2xl p-0"
          data-testid="email-detail-sheet"
        >
          <SheetHeader>
            <div className="flex flex-wrap items-center gap-2">
              <Mail className="h-4 w-4 text-muted-foreground" />
              <SheetTitle className="truncate">
                {selectedEmail?.mail?.subject || t('邮件投递详情', 'Email Delivery Detail')}
              </SheetTitle>
              {selectedEmail && (
                <Badge variant={emailStateVariant(selectedEmail.state)}>
                  {translateEmailState(selectedEmail.state, locale)}
                </Badge>
              )}
            </div>
            <SheetDescription>
              {selectedEmail
                ? `${translateEmailType(selectedEmail.type, locale)} · ${selectedEmail.recipient}`
                : ''}
            </SheetDescription>
          </SheetHeader>

          {selectedEmail && (
            <ScrollArea className="flex-1 px-6 py-5">
              <div className="space-y-5 pb-4">
                {selectedEmail.last_error && (
                  <Alert variant="destructive" data-testid="email-detail-error-alert">
                    <AlertTriangle className="h-4 w-4" />
                    <AlertTitle className="text-xs">{t('发送失败错误详情', 'Delivery Failure Detail')}</AlertTitle>
                    <AlertDescription className="font-mono text-[11px] break-words">
                      {selectedEmail.last_error}
                    </AlertDescription>
                  </Alert>
                )}

                <div className="grid grid-cols-1 gap-3 rounded-lg border border-border bg-zinc-50/70 p-4 sm:grid-cols-2">
                  <div>
                    <div className="text-[11px] text-muted-foreground">{t('收件人', 'Recipient')}</div>
                    <div className="mt-0.5 break-all text-xs font-medium text-foreground">
                      {selectedEmail.recipient || '—'}
                    </div>
                  </div>
                  <div>
                    <div className="text-[11px] text-muted-foreground">{t('关联订单', 'Order')}</div>
                    <div className="mt-0.5 font-mono text-xs text-foreground">
                      {selectedEmail.order_number ? `#${selectedEmail.order_number}` : '—'}
                    </div>
                  </div>
                  <div>
                    <div className="text-[11px] text-muted-foreground">{t('创建时间', 'Created At')}</div>
                    <div className="mt-0.5 text-xs tabular-nums text-foreground">
                      {formatDateTime(selectedEmail.created_at, locale)}
                    </div>
                  </div>
                  <div>
                    <div className="text-[11px] text-muted-foreground">{t('实际送达时间', 'Sent At')}</div>
                    <div className="mt-0.5 text-xs tabular-nums text-foreground">
                      {formatDateTime(selectedEmail.sent_at, locale)}
                    </div>
                  </div>
                  <div>
                    <div className="text-[11px] text-muted-foreground">{t('尝试次数', 'Attempts')}</div>
                    <div className="mt-0.5 text-xs tabular-nums text-foreground">
                      {selectedEmail.attempts ?? 0}
                    </div>
                  </div>
                  <div>
                    <div className="text-[11px] text-muted-foreground">SMTP Message ID</div>
                    <div className="mt-0.5 break-all font-mono text-[11px] text-foreground">
                      {selectedEmail.message_id || '—'}
                    </div>
                  </div>
                </div>

                <div className="space-y-2">
                  <div className="flex items-center justify-between gap-2">
                    <div className="text-xs font-semibold text-foreground">
                      {t('邮件正文预览', 'Email Body Preview')}
                    </div>
                    <Button
                      type="button"
                      size="sm"
                      variant="ghost"
                      className="h-7 px-2 text-xs"
                      onClick={() => setShowRawHtml(prev => !prev)}
                    >
                      <Code2 className="h-3.5 w-3.5" />
                      {showRawHtml ? t('渲染预览', 'Rendered View') : t('查看 HTML 源码', 'Raw HTML')}
                    </Button>
                  </div>

                  {selectedEmail.mail?.html ? (
                    showRawHtml ? (
                      <pre className="max-h-96 overflow-auto rounded-lg border border-border bg-zinc-50 p-3 font-mono text-[11px] leading-relaxed text-foreground">
                        {selectedEmail.mail.html}
                      </pre>
                    ) : (
                      <div className="overflow-hidden rounded-lg border border-border bg-white">
                        <iframe
                          title={t('邮件正文沙箱预览', 'Email HTML Preview')}
                          sandbox=""
                          srcDoc={selectedEmail.mail.html}
                          className="h-[420px] w-full border-0"
                          data-testid="email-detail-iframe"
                        />
                      </div>
                    )
                  ) : (
                    <div className="rounded-lg border border-dashed border-border py-8 text-center text-xs text-muted-foreground">
                      {t('该日志记录未保存 HTML 正文内容。', 'No HTML body stored for this email entry.')}
                    </div>
                  )}
                </div>
              </div>
            </ScrollArea>
          )}
        </SheetContent>
      </Sheet>
    </div>
  )
}
