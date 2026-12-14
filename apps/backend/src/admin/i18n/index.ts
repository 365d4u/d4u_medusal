import { installAdminBrandTitleSync, migrateAdminLanguage } from '../lib/admin-i18n'
import en from './json/en.json'
import zhCN from './json/zhCN.json'

// This extension loads even on native routes without custom widgets.
migrateAdminLanguage()
installAdminBrandTitleSync()

export default {
  en: {
    translation: en,
  },
  zhCN: {
    translation: zhCN,
  },
}
