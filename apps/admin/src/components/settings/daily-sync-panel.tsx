'use client'

import { useEffect, useState } from 'react'
import { RefreshCw } from 'lucide-react'
import { useAdminI18n } from '@/lib/i18n'
import { phase3Api, type DailySyncStatus } from '@/lib/phase3-api'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'

export function DailySyncPanel() {
  const { locale, t } = useAdminI18n()
  const [data, setData] = useState<DailySyncStatus>()
  const [revision, setRevision] = useState(0)
  const [sending, setSending] = useState(false)
  const [error, setError] = useState<'load'|'start'>()
  useEffect(() => {
    const controller = new AbortController()
    let timer: ReturnType<typeof setTimeout>
    async function refresh() {
      try {
        const next = await phase3Api.dailySyncStatus(controller.signal)
        if (controller.signal.aborted) return
        setData(next)
        setError(old => old === 'load' ? undefined : old)
        timer = setTimeout(refresh, next.running ? 5000 : 60000)
      } catch {
        if (!controller.signal.aborted) setError('load')
      }
    }
    void refresh()
    return () => { controller.abort(); clearTimeout(timer) }
  }, [revision])

  async function start(mode: 'manual'|'retry') {
    setError(undefined)
    setSending(true)
    try { await phase3Api.startDailySync(mode) }
    catch { setError('start') }
    finally { setSending(false); setRevision(n => n+1) }
  }

  const report = data?.report
  const busy = sending || data?.running
  const reasons: Record<string,string> = {
    INVALID_CODE:t('检查产品编号', 'Check product code'),
    INVALID_TIME:t('检查出货时间', 'Check shipment date'),
    INVALID_MEDIA:t('检查素材附件', 'Check attachments'),
    FORMAT:t('仅支持 JPG、PNG、WebP、GIF、MP4', 'Use JPG, PNG, WebP, GIF or MP4'),
    TOO_LARGE:t('图片限 10 MiB，视频限 50 MiB', 'Image limit 10 MiB, video limit 50 MiB'),
    CLI_CONFLICT:t('该编号已有手动发布记录', 'Product already published manually'),
    CAPACITY:t('时间线已达容量上限', 'Timeline size limit reached'),
    STORAGE:t('上传 R2 失败', 'R2 upload failed'),
    MISSING_FIELD:t('检查飞书表字段', 'Check Feishu column names'),
    UNKNOWN_VISIBILITY:t('检查 no post 字段类型', 'Check the no post field type'),
    STATUS_TYPE:t('新官网同步状态需为文本列', 'Sync status must be a text column'),
    INTERRUPTED:t('上次任务中断，请重新同步', 'Run interrupted. Start another sync.'),
    TIMEOUT:t('素材处理超时', 'Media processing timed out'),
    INTERNAL:t('内部错误，请检查同步配置', 'Internal error. Check sync configuration.'),
  }
  function describe(code:string) {
    if (reasons[code]) return reasons[code]
    if (/^(WRITE|STATUS_FIELD)/.test(code)) return t('飞书状态回写失败', 'Feishu status write failed') + ' · ' + code
    if (code.startsWith('DOWNLOAD')) return t('下载附件失败', 'Attachment download failed') + ' · ' + code
    return t('飞书读取失败', 'Feishu read failed') + ' · ' + code
  }
  return (
    <Card>
      <CardHeader>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <CardTitle>{t('飞书每日出货', 'Feishu daily shipments')}</CardTitle>
          <Button variant="ghost" size="sm" onClick={() => { setError(undefined); setRevision(n=>n+1) }}>
            <RefreshCw className="size-4" />{t('刷新状态', 'Refresh')}
          </Button>
        </div>
        <CardDescription aria-live="polite">
          {!data ? t('正在读取状态', 'Loading status') : !data.enabled
            ? t('同步未启用，请检查服务端配置。', 'Disabled. Check server configuration.')
            : busy ? t('正在同步…', 'Sync in progress…')
              : t('每 10 分钟自动同步，标为 NO POST 的产品会下架。', 'Syncs every 10 minutes. NO POST products are withdrawn.')}
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-3 text-sm">
        {error && <p role="alert" className="text-destructive">{error === 'start'
          ? t('未能启动，请刷新状态后重试。', 'Could not start. Refresh and retry.')
          : t('读取同步状态失败。', 'Could not load status.')}</p>}
        {report && (
          <>
            <p>{report.finished ? t('上次结束时间', 'Last finished') : t('开始时间', 'Started')}
              {' '}{new Date(report.finished ?? report.started).toLocaleString(locale)}</p>
            {report.error && <p role="alert" className="text-destructive">{describe(report.error)}</p>}
            {report.finished && <dl className="grid grid-cols-3 gap-3 sm:grid-cols-6">
              {[[t('读取','Read'),report.scanned],[t('新增','Added'),report.added],[t('更新','Updated'),report.updated],
                [t('下架','Removed'),report.removed],[t('待处理','Pending'),report.pending],[t('失败','Failed'),report.failed]]
                .map(([label,value]) => <div key={label}><dt className="text-muted-foreground">{label}</dt>
                  <dd className="text-lg font-medium tabular-nums">{value}</dd></div>)}
            </dl>}
            {report.failed > 0 && <details>
              <summary className="cursor-pointer">{t('查看失败记录（最多 100 条）','Show failures (up to 100)')}</summary>
              <ul className="mt-2 max-h-48 space-y-1 overflow-auto">
                {report.failures.map(row => <li key={row.id}>{row.code || row.id} · {describe(row.reason)}</li>)}
              </ul>
            </details>}
          </>
        )}
        <div className="flex flex-wrap gap-2">
          <Button size="sm" disabled={!data?.enabled || busy} onClick={()=>void start('manual')}>{t('立即同步','Sync now')}</Button>
          <Button size="sm" variant="outline" disabled={!data?.enabled || busy || !report?.failed}
            onClick={()=>void start('retry')}>{t('重试失败记录','Retry failed records')}</Button>
        </div>
      </CardContent>
    </Card>
  )
}
