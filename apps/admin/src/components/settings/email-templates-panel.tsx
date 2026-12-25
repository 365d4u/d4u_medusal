'use client'

import * as React from 'react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Textarea } from '@/components/ui/textarea'
import { useAdminI18n } from '@/lib/i18n'
import { phase3Api, formatPhase3Error, type EmailTemplatesResponse } from '@/lib/phase3-api'

export function EmailTemplatesPanel({ canEdit }: { canEdit: boolean }) {
  const { t, locale } = useAdminI18n()
  const [data, setData] = React.useState<EmailTemplatesResponse>()
  const [selected, setSelected] = React.useState(0)
  const [busy, setBusy] = React.useState(false)
  const [preview, setPreview] = React.useState<{ subject: string; html: string }>()
  const current = data?.templates[selected]

  async function perform(action: 'load' | 'preview' | 'save') {
    if (busy || (!canEdit && action !== 'load')) return
    setBusy(true)
    setPreview(undefined)
    try {
      if (action === 'load') {
        setData(await phase3Api.getEmailTemplates())
        setSelected(0)
      } else if (data && current) {
        if (action === 'preview') setPreview(await phase3Api.previewEmailTemplate(current))
        else {
          const saved = await phase3Api.saveEmailTemplates(data)
          setData({ revision: saved.revision, templates: data.templates.map(row => ({
            ...row, ...saved.templates.find(item => item.id === row.id),
          })) })
          toast.success(t('已保存邮件模板', 'Templates saved'))
        }
      }
    } catch (err) {
      toast.error(formatPhase3Error(err, locale))
    } finally {
      setBusy(false)
    }
  }

  function update(field: 'subject' | 'html', value: string) {
    if (!canEdit || !data || busy) return
    setPreview(undefined)
    setData({ ...data, templates: data.templates.map((item, i) => i === selected ? { ...item, [field]: value } : item) })
  }

  return (
    <fieldset disabled={busy} className="mb-5 space-y-3 rounded-lg border bg-card p-4 text-sm">
      <div className="flex items-center justify-between gap-2">
        <h2 className="font-semibold">{t('通知邮件模板', 'Notification templates')}</h2>
        <Button variant="outline" size="sm" onClick={() => {
          if (!data || !canEdit || window.confirm(t('重新加载会放弃未保存的修改，继续吗？', 'Reload and discard unsaved changes?'))) void perform('load')
        }}>{data ? t('重新加载', 'Reload') : canEdit ? t('编辑模板', 'Edit templates') : t('查看模板', 'View templates')}</Button>
      </div>
      {data && current && <>
        <select className="w-full rounded-md border bg-background p-2" aria-label={t('模板', 'Template')}
          value={selected} onChange={event => { setSelected(Number(event.target.value)); setPreview(undefined) }}>
          {data.templates.map((item, i) => <option key={item.id} value={i}>{item.name}</option>)}
        </select>
        <p className="text-muted-foreground">{current.trigger} · {current.recipient} · {current.enabled ? t('启用中', 'Enabled') : t('未启用', 'Disabled')}</p>
        <label className="block">{t('邮件主题', 'Subject')}
          <Input readOnly={!canEdit} value={current.subject} onChange={e => update('subject', e.target.value)} />
        </label>
        <label className="block">{t('正文 HTML', 'Body HTML')}
          <Textarea readOnly={!canEdit} rows={10} className="font-mono text-xs" value={current.html} onChange={e => update('html', e.target.value)} />
        </label>
        {canEdit && <div className="flex gap-2">
          <Button variant="outline" onClick={() => void perform('preview')}>{t('预览', 'Preview')}</Button>
          <Button onClick={() => void perform('save')}>{t('保存所有模板', 'Save all templates')}</Button>
        </div>}
        {canEdit && preview && <>
          <strong>{preview.subject}</strong>
          <iframe title={t('邮件预览', 'Email preview')} sandbox="" referrerPolicy="no-referrer"
            className="pointer-events-none h-96 w-full bg-white" tabIndex={-1}
            srcDoc={'<meta http-equiv="Content-Security-Policy" content="default-src \'none\'; style-src \'unsafe-inline\'">' + preview.html} />
        </>}
      </>}
    </fieldset>
  )
}
