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
  formatLocaleNumber,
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

type LogFetchStatus = 'loading' | 'loaded' | 'error'

function emailStateVariant(state: string): BadgeProps['variant'] {
  switch (state) {
    case 'sent':
    case 'delivered':
      return 'success'
    case 'pending':
    case 'uncertain':
    case 'retry':
      return 'warning'
    case 'sending':
      return 'info'
    case 'failed':
    case 'quarantined':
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
  const [count, setCount] = React.useState<number | null>(null)
  const [logStatus, setLogStatus] = React.useState<LogFetchStatus>('loading')
  const [errorObj, setErrorObj] = React.useState<unknown>(null)

  const [selectedEmail, setSelectedEmail] = React.useState<EmailLogEntry | null>(null)
  const [showRawHtml, setShowRawHtml] = React.useState(false)

  const reqSeqRef = React.useRef(0)

  // P1-9: Zero `locale` dependency so toggling UI language NEVER refetches
  const loadLogs = React.useCallback(async () => {
    const seq = ++reqSeqRef.current
    setLogStatus('loading')
    setErrorObj(null)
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
      setLogStatus('loaded')
    } catch (err) {
      if (seq !== reqSeqRef.current) return
      // P1-6: Clear stale count & rows on error so old total / fake 0 / invalid pagination never show!
      setEmails([])
      setCount(null)
      setErrorObj(err)
      setLogStatus('error')
    }
  }, [appliedQuery, stateFilter, offset])

  React.useEffect(() => {
    void loadLogs()
  }, [loadLogs])

  const handleSearchSubmit = (e: React.FormEvent) => {
    e.preventDefault()
    setOffset(0)
    setAppliedQuery(queryInput.trim())
  }

  const errorMessage = errorObj ? formatPhase3Error(errorObj, locale) : null

  return (
    <div className="space-y-4" data-testid="email-log-panel">
      {/* Error Alert */}
      {logStatus === 'error' && errorMessage && (
        <Alert variant="destructive" data-testid="email-log-error">
          <AlertTriangle className="h-4 w-4" />
          <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
            <div>
              <AlertTitle>{t('加载邮件日志失败', 'Failed to load email logs')}</AlertTitle>
              <AlertDescription>{errorMessage}</AlertDescription>
            </div>
            <Button
              type="button"
              size="sm"
              variant="outline"
              className="bg-background shrink-0"
              onClick={() => void loadLogs()}
              data-testid="email-log-retry-btn"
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
                  placeholder={t('搜索收件人、订单号、主题或邮件 ID', 'Recipient, order #, subject or Message-ID')}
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
              disabled={logStatus === 'loading'}
              onClick={() => void loadLogs()}
              data-testid="email-log-refresh-btn"
            >
              <RefreshCw className={logStatus === 'loading' ? 'h-3.5 w-3.5 animate-spin' : 'h-3.5 w-3.5'} />
              {t('刷新', 'Refresh')}
            </Button>
          </form>
        </CardContent>
      </Card>

      {/* Email Log Table */}
      <Card className="overflow-hidden">
        {logStatus === 'loading' && emails.length === 0 ? (
          <CardContent className="space-y-2.5 pt-6">
            <Skeleton className="h-10 w-full" />
            <Skeleton className="h-10 w-full" />
            <Skeleton className="h-10 w-full" />
          </CardContent>
        ) : logStatus === 'error' ? (
          // P1-6: Never show empty-list copy or stale count/pagination on error!
          <CardContent className="py-10 text-center space-y-3" data-testid="email-log-error-state">
            <div className="text-sm text-muted-foreground">
              {t('无法读取邮件发送日志（总数未知：—），请点击重试。', 'Unable to load email logs (total unknown: —). Click Retry.')}
            </div>
            <Button type="button" size="sm" variant="outline" onClick={() => void loadLogs()}>
              <RefreshCw className="h-3.5 w-3.5" />
              {t('重试', 'Retry')}
            </Button>
          </CardContent>
        ) : emails.length === 0 ? (
          <CardContent className="py-12 text-center text-sm text-muted-foreground" data-testid="email-log-empty">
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
                        className="font-mono text-xs font-medium text-blue-700 underline underline-offset-2 hover:text-blue-900 dark:text-blue-400 dark:hover:text-blue-300"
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
                    {formatLocaleNumber(Number(entry.attempts ?? 0), locale)}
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

        {/* Pagination Footer: ONLY visible when loaded with real count (P1-6) */}
        {logStatus === 'loaded' && count !== null && (
          <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border px-4 py-3 text-xs text-muted-foreground">
            <span className="tabular-nums" data-testid="email-log-footer-count">
              {t(
                `共 ${formatLocaleNumber(count, locale)} 封邮件日志`,
                `${formatLocaleNumber(count, locale)} email log entries`
              )}
            </span>
            <div className="flex items-center gap-2">
              <Button
                type="button"
                size="sm"
                variant="outline"
                disabled={offset === 0}
                onClick={() => setOffset(Math.max(0, offset - PAGE_LIMIT))}
              >
                {t('上一页', 'Previous')}
              </Button>
              <Button
                type="button"
                size="sm"
                variant="outline"
                disabled={offset + PAGE_LIMIT >= count}
                onClick={() => setOffset(offset + PAGE_LIMIT)}
              >
                {t('下一页', 'Next')}
              </Button>
            </div>
          </div>
        )}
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
                {selectedEmail.state === 'uncertain' && (
                  <Alert>
                    <AlertTriangle className="h-4 w-4" />
                    <AlertTitle>{t('投递结果待核实', 'Delivery needs verification')}</AlertTitle>
                    <AlertDescription>
                      {t('系统已暂停自动重试。请按收件人、邮件 ID 和主题核对发信服务器记录，确认缺失后才能补发。',
                        'Automatic retries are paused. Check the mail server by recipient, Message-ID and subject before authorizing a replacement.')}
                    </AlertDescription>
                  </Alert>
                )}
                {selectedEmail.last_error && (
                  <Alert variant="destructive" data-testid="email-detail-error-alert">
                    <AlertTriangle className="h-4 w-4" />
                    <AlertTitle className="text-xs">{t('发送记录', 'Delivery status')}</AlertTitle>
                    <AlertDescription className="font-mono text-[11px] break-words">
                      {selectedEmail.last_error}
                    </AlertDescription>
                  </Alert>
                )}

                {[selectedEmail.smtp_error, selectedEmail.recovery_error].map((detail, index) => detail && (
                  <div key={index} className="space-y-1 text-xs">
                    <p className="font-medium">{index ? t('补发异常', 'Replacement error') : t('原邮件异常', 'Original delivery error')}</p>
                    <p className="font-mono break-all">{[detail.at, detail.attempt && '#' + detail.attempt, detail.code, detail.command,
                      detail.timeout, detail.response_code, detail.elapsed_ms != null && detail.elapsed_ms + ' ms'].filter(Boolean).join(' · ')}</p>
                    {typeof detail.body_read === 'boolean' && <p>{detail.body_read
                      ? t('已开始读取邮件正文', 'Message stream started')
                      : t('尚未读取邮件正文', 'Message stream not started')}</p>}
                  </div>
                ))}

                <div className="grid grid-cols-1 gap-3 rounded-lg border border-border bg-muted/50 p-4 sm:grid-cols-2">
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
                      {formatLocaleNumber(Number(selectedEmail.attempts ?? 0), locale)}
                    </div>
                  </div>
                  <div>
                    <div className="text-[11px] text-muted-foreground">SMTP Message ID</div>
                    <div className="mt-0.5 break-all font-mono text-[11px] text-foreground">
                      {selectedEmail.message_id || '—'}
                    </div>
                  </div>
                  {selectedEmail.recovery_id && selectedEmail.recovery_id !== selectedEmail.message_id && (
                    <div className="sm:col-span-2">
                      <div className="text-[11px] text-muted-foreground">{t('补发邮件 ID', 'Replacement Message-ID')}</div>
                      <div className="mt-0.5 break-all font-mono text-[11px]">{selectedEmail.recovery_id}</div>
                    </div>
                  )}
                  {selectedEmail.delivered_at && (
                    <div className="sm:col-span-2 text-xs">{t('对方服务器接收时间', 'Recipient server accepted at')} {selectedEmail.delivered_at}</div>
                  )}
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
                      <pre className="max-h-96 overflow-auto rounded-lg border border-border bg-muted/50 p-3 font-mono text-[11px] leading-relaxed text-foreground">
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
