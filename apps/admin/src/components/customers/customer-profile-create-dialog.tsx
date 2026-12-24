'use client'

import * as React from 'react'
import { toast } from 'sonner'
import { AlertTriangle, Loader2, UserPlus } from 'lucide-react'
import {
  customerProfilesApi,
  formatCustomerProfileError,
  type AdminCustomerProfileMutationResponse,
} from '@/lib/customer-profiles-api'
import { useAdminI18n } from '@/lib/i18n'
import { Alert, AlertDescription } from '@/components/ui/alert'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'

interface CustomerProfileCreateDialogProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  onCreated: (result: AdminCustomerProfileMutationResponse) => void
}

export function CustomerProfileCreateDialog({
  open,
  onOpenChange,
  onCreated,
}: CustomerProfileCreateDialogProps) {
  const { locale, t } = useAdminI18n()

  const [displayName, setDisplayName] = React.useState('')
  const [email, setEmail] = React.useState('')
  const [phone, setPhone] = React.useState('')
  const [contactChannel, setContactChannel] = React.useState('')
  const [submitting, setSubmitting] = React.useState(false)
  const [submitError, setSubmitError] = React.useState<string | null>(null)

  const hasAnyField = Boolean(
    displayName.trim() || email.trim() || phone.trim() || contactChannel.trim()
  )

  const resetForm = React.useCallback(() => {
    setDisplayName('')
    setEmail('')
    setPhone('')
    setContactChannel('')
    setSubmitError(null)
  }, [])

  const handleOpenChange = (nextOpen: boolean) => {
    if (!nextOpen && !submitting) {
      resetForm()
    }
    onOpenChange(nextOpen)
  }

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!hasAnyField || submitting) return

    setSubmitting(true)
    setSubmitError(null)
    try {
      const result = await customerProfilesApi.create({
        display_name: displayName.trim() || undefined,
        email: email.trim() || undefined,
        phone: phone.trim() || undefined,
        contact_channel: contactChannel.trim() || undefined,
      })
      toast.success(
        t(`已新建客户 ${result.customer_no}`, `Created customer ${result.customer_no}`)
      )
      resetForm()
      onOpenChange(false)
      onCreated(result)
    } catch (err) {
      setSubmitError(formatCustomerProfileError(err, locale))
    } finally {
      setSubmitting(false)
    }
  }

  return (
    <Dialog open={open} onOpenChange={handleOpenChange}>
      <DialogContent
        className="max-w-md bg-background border-[#E5E2DC] dark:border-border"
        data-testid="create-customer-dialog"
      >
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2 text-base">
            <UserPlus className="h-4 w-4" />
            {t('新建客户', 'New Customer')}
          </DialogTitle>
          <DialogDescription>
            {t(
              '至少填写以下任意一项，客户号将自动分配。',
              'Fill in at least one field. A customer number will be assigned automatically.'
            )}
          </DialogDescription>
        </DialogHeader>

        <form onSubmit={handleSubmit} className="space-y-4">
          <div className="space-y-1.5">
            <Label htmlFor="create-customer-name" className="text-xs font-medium">
              {t('客户姓名', 'Name')}
            </Label>
            <Input
              id="create-customer-name"
              value={displayName}
              onChange={e => setDisplayName(e.target.value)}
              maxLength={200}
              placeholder={t('例如 Alice Chen', 'e.g. Alice Chen')}
              data-testid="create-customer-name-input"
            />
          </div>

          <div className="space-y-1.5">
            <Label htmlFor="create-customer-email" className="text-xs font-medium">
              {t('主邮箱', 'Primary Email')}
            </Label>
            <Input
              id="create-customer-email"
              type="email"
              value={email}
              onChange={e => setEmail(e.target.value)}
              maxLength={254}
              placeholder="name@example.com"
              data-testid="create-customer-email-input"
            />
          </div>

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div className="space-y-1.5">
              <Label htmlFor="create-customer-phone" className="text-xs font-medium">
                {t('联系电话', 'Phone')}
              </Label>
              <Input
                id="create-customer-phone"
                value={phone}
                onChange={e => setPhone(e.target.value)}
                maxLength={64}
                placeholder="+1 305-555-0101"
                data-testid="create-customer-phone-input"
              />
            </div>

            <div className="space-y-1.5">
              <Label htmlFor="create-customer-channel" className="text-xs font-medium">
                {t('联系渠道', 'Contact Channel')}
              </Label>
              <Input
                id="create-customer-channel"
                value={contactChannel}
                onChange={e => setContactChannel(e.target.value)}
                maxLength={128}
                placeholder={t('如 WhatsApp / Instagram', 'e.g. WhatsApp / Instagram')}
                data-testid="create-customer-channel-input"
              />
            </div>
          </div>

          {submitError ? (
            <Alert variant="destructive" data-testid="create-customer-error">
              <AlertTriangle className="h-4 w-4" />
              <AlertDescription className="text-xs">{submitError}</AlertDescription>
            </Alert>
          ) : null}

          <DialogFooter>
            <Button
              type="button"
              variant="outline"
              disabled={submitting}
              onClick={() => handleOpenChange(false)}
            >
              {t('取消', 'Cancel')}
            </Button>
            <Button
              type="submit"
              disabled={!hasAnyField || submitting}
              className="bg-[#0B0B0B] text-white hover:bg-[#0B0B0B]/90 dark:bg-primary dark:text-primary-foreground"
              data-testid="create-customer-submit-btn"
            >
              {submitting ? (
                <>
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  {t('创建中...', 'Creating...')}
                </>
              ) : (
                t('创建客户', 'Create Customer')
              )}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}
