import { spawn } from 'node:child_process'
import { setTimeout as wait } from 'node:timers/promises'
import type { CliLoginResult, CliLoginStart, CliStaffUser, CliWhoami } from '../../../contracts/src/catalog-cli'
import { api, apiUrl, configure, loginRequest, output, saveCredentials } from '../runtime'

function openBrowser(link: string) {
  const windows = process.platform === 'win32'
  const command = windows ? 'cmd.exe' : process.platform === 'darwin' ? 'open' : 'xdg-open'
  const args = windows ? ['/d', '/s', '/c', 'start "" "' + link + '"'] : [link]
  const child = spawn(command, args, { detached: true, stdio: 'ignore', windowsVerbatimArguments: windows })
  const fallback = () => console.error('无法自动打开浏览器，请复制上方链接手动登录。')
  child.once('error', fallback)
  child.once('exit', code => { if (code) fallback() })
  child.unref()
}

function describe(user: CliStaffUser) {
  console.log('员工 ' + user.name + ' (' + user.user_id + ')' + (user.is_super_admin ? ' · 超级管理员' : ''))
  console.log('部门 ' + (user.department_names.join('、') || '未分配'))
  console.log('CLI 模块 ' + (user.cli_domains.join(', ') || '暂无'))
}

export async function login(override?: string, noOpen?: boolean) {
  const url = apiUrl(override)
  const { poll_id, poll_secret, authorize_url, expires_in } = await loginRequest<CliLoginStart>(url, 'start', {})
  const origin = new URL(url).origin
  // Only launch the fixed IAM path for the chosen API, including on Windows.
  if (!/^[\w-]{1,128}$/.test(poll_id) || !poll_secret || !Number.isFinite(expires_in) ||
      authorize_url !== origin + '/auth/staff/iam/start?client=cli&cli_tx=' + poll_id || /[%!"^]/.test(authorize_url))
    throw new Error('Invalid IAM authorization URL or transaction')
  const deadline = Date.now() + Math.min(300, expires_in) * 1000
  console.error('请在本机浏览器中打开以下链接登录 365D IAM，勿转发给他人。\n' + authorize_url)
  if (!noOpen) openBrowser(authorize_url)
  while (Date.now() < deadline) {
    const result = await loginRequest<CliLoginResult>(url, 'poll', { poll_id, poll_secret }, Math.max(1, deadline - Date.now()))
    if (result.status === 'pending') {
      await wait(Math.min(1500, deadline - Date.now()))
      continue
    }
    if (result.status !== 'approved') throw new Error(result.message)
    const { access_token, expires_at, user } = result
    if (!access_token || !(Date.parse(expires_at) > Date.now()) || !user?.user_id) throw new Error('Invalid IAM session')
    if (override) configure(url)
    saveCredentials(url, access_token, expires_at)
    if (process.env.D4U_TOKEN?.trim()) console.error('注意，D4U_TOKEN 会优先于本机登录凭证。')
    return output({ status: 'approved', expires_at, user }, () => describe(user))
  }
  throw new Error('登录已超时，请重新运行 d4u login')
}

export async function whoami() {
  const user = await api().request<CliWhoami>('whoami')
  output(user, () => {
    describe(user)
    console.log('权限 ' + user.permissions.join(', '))
    console.log('环境 ' + user.environment + ' · ' + user.storefront_origin)
  })
}
