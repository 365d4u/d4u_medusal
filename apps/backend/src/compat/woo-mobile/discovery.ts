import { XMLParser, XMLValidator } from 'fast-xml-parser'
import { localDate, WooError } from '../../lib/woocommerce-contract'
import { wooMobileOrigin } from './auth'

const siteName = '365D4U'
// Android's self-hosted site discovery checks these names before showing the
// sign-in form. They are denied stubs, with no WordPress content or write access.
const restrictedMethods = new Set([
  'wp.getProfile', 'wp.getPage', 'wp.getCommentStatusList', 'wp.newComment',
  'wp.editComment', 'wp.deleteComment', 'wp.getComments', 'wp.getComment',
  'wp.getOptions', 'wp.uploadFile', 'wp.newCategory', 'wp.getTags',
  'wp.getCategories', 'wp.editPage', 'wp.deletePage', 'wp.newPage', 'wp.getPages',
])
const xmlRpcMethods = ['demo.sayHello', 'system.listMethods', 'wp.getUsersBlogs', ...restrictedMethods]
const xmlParser = new XMLParser({
  parseTagValue: false,
  trimValues: false,
  ignoreDeclaration: true,
  processEntities: true,
})

export function mobileSiteIndex(now = new Date()) {
  const url = wooMobileOrigin()
  const timezone = process.env.WOO_COMPAT_TIMEZONE || 'UTC'
  const gmtOffset = (Date.parse(localDate(now, timezone) + 'Z') - Math.floor(now.getTime() / 1000) * 1000) / 3600000
  return {
    name: siteName,
    description: 'Medusa store with a Woo-compatible mobile order API',
    url,
    home: url,
    timezone_string: timezone,
    gmt_offset: gmtOffset,
    namespaces: ['wp/v2', 'wc/v3', 'wc-analytics', 'wc-admin'],
    authentication: {
      'application-passwords': { endpoints: { authorization: url + '/wp-admin/authorize-application.php' } },
    },
  }
}

// The fixed-amount invoice workflow in invoices.ts bills in USD and takes no separate tax or shipping charges.
export const mobileGeneralSettings = [
  { id: 'woocommerce_default_country', label: 'Country / State', type: 'select', value: 'US' },
  { id: 'woocommerce_currency', label: 'Currency', type: 'select', value: 'USD' },
  { id: 'woocommerce_currency_pos', label: 'Currency position', type: 'select', value: 'left' },
  { id: 'woocommerce_price_thousand_sep', label: 'Thousands separator', type: 'text', value: ',' },
  { id: 'woocommerce_price_decimal_sep', label: 'Decimal separator', type: 'text', value: '.' },
  { id: 'woocommerce_price_num_decimals', label: 'Decimal places', type: 'number', value: '2' },
  { id: 'woocommerce_calc_taxes', label: 'Calculate additional taxes', type: 'checkbox', value: 'no' },
]

export function mobileSystemStatus() {
  const url = wooMobileOrigin()
  // iOS looks up this protocol identifier by filename. Order entry uses the
  // 6.3 auto-draft workflow and the payment_url field introduced in 6.4.
  const orderApiVersion = '6.4.0'
  return {
    active_plugins: [{
      plugin: 'woocommerce/woocommerce.php',
      name: '365D4U Medusa mobile order adapter',
      version: orderApiVersion,
      version_latest: orderApiVersion,
      url,
      author_name: siteName,
      author_url: url,
      network_activated: false,
    }],
    inactive_plugins: [],
  }
}

function xmlEscape(value: string) {
  return value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
}

function stringValue(value: string) {
  return '<value><string>' + xmlEscape(value) + '</string></value>'
}

function rpcSuccess(value: string) {
  return '<?xml version="1.0"?><methodResponse><params><param>' + value + '</param></params></methodResponse>'
}

function rpcFault(code: number, message: string) {
  return '<?xml version="1.0"?><methodResponse><fault><value><struct>' +
    '<member><name>faultCode</name><value><int>' + code + '</int></value></member>' +
    '<member><name>faultString</name>' + stringValue(message) + '</member>' +
    '</struct></value></fault></methodResponse>'
}

function rpcStringParameter(param: any) {
  const value = param?.value
  return typeof value === 'string' ? value : value?.string
}

/** Only the local staff binding for this store is visible to an authorized app. */
export async function mobileXmlRpc(
  body: unknown,
  authorizeLocalStaff: (username: string, password: string) => Promise<unknown>,
) {
  const xml = Buffer.isBuffer(body) ? body.toString('utf8') : body
  if (typeof xml !== 'string' || Buffer.byteLength(xml) > 8192 ||
      xml.includes('<!') || XMLValidator.validate(xml) !== true) {
    return rpcFault(-32700, 'Invalid XML-RPC request.')
  }
  let call
  try {
    call = xmlParser.parse(xml).methodCall
  } catch {
    return rpcFault(-32700, 'Invalid XML-RPC request.')
  }
  const methodName = typeof call?.methodName === 'string' ? call.methodName.trim() : ''
  switch (methodName) {
    case 'demo.sayHello':
      return rpcSuccess(stringValue('Hello!'))
    case 'system.listMethods':
      return rpcSuccess('<value><array><data>' + xmlRpcMethods.map(stringValue).join('') + '</data></array></value>')
    case 'wp.getUsersBlogs': {
      const params = call.params?.param
      if (!Array.isArray(params) || params.length !== 2) return rpcFault(-32602, 'Expected two string parameters.')
      const [username, password] = params.map(rpcStringParameter)
      if (typeof username !== 'string' || typeof password !== 'string' || !username || username.includes(':') || !password) {
        return rpcFault(-32602, 'Expected two string parameters.')
      }
      try {
        await authorizeLocalStaff(username, password)
      } catch (error) {
        if (error instanceof WooError && (error.status === 401 || error.status === 403)) {
          return rpcFault(403, 'Invalid store application credentials.')
        }
        throw error
      }
      const origin = wooMobileOrigin()
      const fields = [
        ['isAdmin', '<value><boolean>0</boolean></value>'],
        ['url', stringValue(origin + '/')],
        ['blogid', stringValue('1')],
        ['blogName', stringValue(siteName)],
        ['xmlrpc', stringValue(origin + '/xmlrpc.php')],
      ]
      const members = fields.map(([name, value]) => '<member><name>' + name + '</name>' + value + '</member>').join('')
      return rpcSuccess('<value><array><data><value><struct>' + members + '</struct></value></data></array></value>')
    }
    default:
      if (restrictedMethods.has(methodName)) return rpcFault(403, 'This operation is disabled.')
      return rpcFault(-32601, 'Unsupported XML-RPC method.')
  }
}
