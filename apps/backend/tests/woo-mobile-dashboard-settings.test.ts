import assert from 'node:assert/strict'
import { test } from 'node:test'
import { GET as tasks } from '../src/api/wp-json/wc-admin/onboarding/tasks/route'
import { GET as settings } from '../src/api/wp-json/wc/v3/settings/wc_admin/route'
import { GET as setting } from '../src/api/wp-json/wc/v3/settings/wc_admin/[id]/route'
import { mobileAdminSetting, mobileAdminSettings, mobileOnboardingGroups } from '../src/compat/woo-mobile/dashboard-settings'

test('Android can read the setup task group and the live reporting settings', () => {
  assert.deepEqual(mobileOnboardingGroups, [{ id: 'setup', tasks: [] }])
  assert.equal(mobileAdminSettings.length, 2)
  assert.equal(mobileAdminSetting('woocommerce_date_type').value, 'date_paid')
  assert.equal(mobileAdminSetting('woocommerce_analytics_scheduled_import').value, 'no')
  assert.throws(() => mobileAdminSetting('unrelated_setting'), {status:404})
})

test('Dashboard metadata requires a paired Woo device and the mobile feature switch', async t => {
  const enabled = process.env.WOO_MOBILE_ENABLED
  t.after(() => {
    if (enabled === undefined) delete process.env.WOO_MOBILE_ENABLED
    else process.env.WOO_MOBILE_ENABLED = enabled
  })
  for (const [switchValue, expectedStatus] of [['false',404], ['true',401]] as const) {
    process.env.WOO_MOBILE_ENABLED = switchValue
    for (const route of [tasks, settings, setting]) {
      const res = {
        code:200, headers:{} as Record<string,string>,
        setHeader(key:string, value:string) {this.headers[key] = value},
        status(code:number) {this.code = code; return this},
        json(body:any) {return body},
      }
      const result = await route({headers:{},params:{id:'woocommerce_date_type'}}, res)
      assert.equal(res.code, expectedStatus)
      assert.equal(result.data.status, expectedStatus)
      assert.equal(res.headers['Cache-Control'], 'private, no-store')
    }
  }
})
