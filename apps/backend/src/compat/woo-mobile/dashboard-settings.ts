import { wooError } from '../../lib/woocommerce-contract'

// The native reports use the settlement date by default and read Medusa directly.
export const mobileAnalyticsDateType = 'date_paid'
export const mobileAdminSettings = [
  {
    id: 'woocommerce_date_type', label: 'Date type', type: 'select',
    value: mobileAnalyticsDateType, default: mobileAnalyticsDateType,
    options: { date_paid: 'Date paid', date_created: 'Date created', date_completed: 'Date completed' },
  },
  {
    id: 'woocommerce_analytics_scheduled_import', label: 'Scheduled analytics import',
    type: 'checkbox', value: 'no', default: 'no',
  },
]

export function mobileAdminSetting(id: string) {
  const setting = mobileAdminSettings.find(option => option.id === id)
  if (!setting) throw wooError('woocommerce_rest_setting_invalid', 'Setting not found.', 404)
  return setting
}

// The existing Medusa store has no setup tasks registered with Woo's onboarding wizard.
export const mobileOnboardingGroups = [{ id: 'setup', tasks: [] }]
