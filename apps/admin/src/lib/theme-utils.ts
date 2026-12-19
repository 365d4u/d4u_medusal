export type AdminTheme = 'light' | 'dark' | 'system'
export type ResolvedAdminTheme = 'light' | 'dark'

export const ADMIN_THEME_STORAGE_KEY = 'd4u_admin_theme'
export const ADMIN_DARK_MEDIA_QUERY = '(prefers-color-scheme: dark)'

export function parseStoredAdminTheme(value: unknown): AdminTheme {
  if (value === 'light' || value === 'dark' || value === 'system') {
    return value
  }
  return 'light'
}

export function resolveAdminTheme(
  theme: AdminTheme,
  systemPrefersDark: boolean
): ResolvedAdminTheme {
  if (theme === 'dark') return 'dark'
  if (theme === 'light') return 'light'
  return systemPrefersDark ? 'dark' : 'light'
}

export function getAdminThemeInitScript(): string {
  return `(function(){try{var t=window.localStorage.getItem('${ADMIN_THEME_STORAGE_KEY}');var d=t==='dark'||(t==='system'&&window.matchMedia&&window.matchMedia('${ADMIN_DARK_MEDIA_QUERY}').matches);document.documentElement.classList.toggle('dark',d);document.documentElement.style.colorScheme=d?'dark':'light';}catch(e){}})();`
}
