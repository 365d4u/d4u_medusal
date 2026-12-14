import { defineWidgetConfig } from '@medusajs/admin-sdk'
import { Container, Heading, Text } from '@medusajs/ui'
import { AdminLanguageSwitch } from '../components/AdminLanguageSwitch'
import { useAdminI18n } from '../lib/admin-i18n'

const ProfileLanguageWidget = () => {
  const { t } = useAdminI18n()

  return (
    <Container className="divide-y p-0" data-testid="profile-language-widget">
      <div className="flex flex-wrap items-center justify-between gap-4 px-6 py-4">
        <div className="min-w-0">
          <Heading level="h2">{t('d4u.language.profileTitle')}</Heading>
          <Text className="text-ui-fg-subtle" size="small">
            {t('d4u.language.profileDescription')}
          </Text>
        </div>
        <AdminLanguageSwitch />
      </div>
    </Container>
  )
}

export const config = defineWidgetConfig({
  zone: 'profile.details.after',
})

export default ProfileLanguageWidget
