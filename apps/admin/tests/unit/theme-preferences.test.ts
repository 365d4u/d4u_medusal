import assert from 'node:assert/strict'
import test from 'node:test'
import vm from 'node:vm'
import {
  ADMIN_DARK_MEDIA_QUERY,
  ADMIN_THEME_STORAGE_KEY,
  getAdminThemeInitScript,
  parseStoredAdminTheme,
  resolveAdminTheme,
} from '../../src/lib/theme-utils.ts'

test('parseStoredAdminTheme accepts light/dark/system and defaults safely to light', () => {
  assert.equal(ADMIN_THEME_STORAGE_KEY, 'd4u_admin_theme')
  assert.equal(parseStoredAdminTheme('light'), 'light')
  assert.equal(parseStoredAdminTheme('dark'), 'dark')
  assert.equal(parseStoredAdminTheme('system'), 'system')
  assert.equal(parseStoredAdminTheme(null), 'light')
  assert.equal(parseStoredAdminTheme(undefined), 'light')
  assert.equal(parseStoredAdminTheme(''), 'light')
  assert.equal(parseStoredAdminTheme('obsidian'), 'light')
  assert.equal(parseStoredAdminTheme(42), 'light')
})

test('resolveAdminTheme resolves light, dark, and system modes accurately', () => {
  assert.equal(resolveAdminTheme('light', false), 'light')
  assert.equal(resolveAdminTheme('light', true), 'light')
  assert.equal(resolveAdminTheme('dark', false), 'dark')
  assert.equal(resolveAdminTheme('dark', true), 'dark')
  assert.equal(resolveAdminTheme('system', false), 'light')
  assert.equal(resolveAdminTheme('system', true), 'dark')
})

test('getAdminThemeInitScript applies dark class & colorScheme without FOUC and survives restricted localStorage', () => {
  const script = getAdminThemeInitScript()
  assert.ok(script.includes(ADMIN_THEME_STORAGE_KEY))
  assert.ok(script.includes(ADMIN_DARK_MEDIA_QUERY))

  const runInMockDom = (opts: {
    storedValue?: string | null
    throwOnStorage?: boolean
    prefersDark?: boolean
  }) => {
    let hasDark = false
    const style = { colorScheme: '' }
    const sandbox = {
      window: {
        localStorage: {
          getItem() {
            if (opts.throwOnStorage) throw new Error('SecurityError')
            return opts.storedValue ?? null
          },
        },
        matchMedia(query: string) {
          return { matches: query === ADMIN_DARK_MEDIA_QUERY && Boolean(opts.prefersDark) }
        },
      },
      document: {
        documentElement: {
          classList: {
            toggle(name: string, force?: boolean) {
              if (name === 'dark') {
                hasDark = typeof force === 'boolean' ? force : !hasDark
              }
            },
          },
          style,
        },
      },
    }
    vm.runInNewContext(script, sandbox)
    return { hasDark, colorScheme: style.colorScheme }
  }

  assert.deepEqual(runInMockDom({ storedValue: null, prefersDark: true }), {
    hasDark: false,
    colorScheme: 'light',
  })
  assert.deepEqual(runInMockDom({ storedValue: 'dark', prefersDark: false }), {
    hasDark: true,
    colorScheme: 'dark',
  })
  assert.deepEqual(runInMockDom({ storedValue: 'light', prefersDark: true }), {
    hasDark: false,
    colorScheme: 'light',
  })
  assert.deepEqual(runInMockDom({ storedValue: 'system', prefersDark: true }), {
    hasDark: true,
    colorScheme: 'dark',
  })
  assert.deepEqual(runInMockDom({ storedValue: 'system', prefersDark: false }), {
    hasDark: false,
    colorScheme: 'light',
  })
  // Restricted storage must never throw
  assert.deepEqual(runInMockDom({ throwOnStorage: true, prefersDark: true }), {
    hasDark: false,
    colorScheme: '',
  })
})
