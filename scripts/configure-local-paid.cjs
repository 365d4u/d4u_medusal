'use strict'
const fs = require('node:fs')
const path = require('node:path')
const root = path.resolve(__dirname,'..')
const endpoint = 'https://medusa.365d4u.com/v1/order-paid-test'

function update(source, fields) {
  const newline = source.includes('\r\n') ? '\r\n' : '\n'
  const seen = new Set()
  const result = source.split(/\r?\n/).map(line => {
    const key = /^([A-Z_]+)=/.exec(line)?.[1]
    if (!Object.hasOwn(fields,key)) return line
    if (seen.has(key)) throw new Error('Duplicate local queue field: '+key)
    seen.add(key)
    return key+'='+fields[key]
  })
  for (const [key,value] of Object.entries(fields)) {
    if (!seen.has(key)) result.push(key+'='+value)
  }
  return result.join(newline).replace(/(?:\r?\n)*$/,newline)
}

function configure() {
  const {parse} = require('../apps/backend/node_modules/dotenv')
  const settings = path.join(root,'.private','medusa-test-client.env')
  const test = fs.existsSync(settings) ? parse(fs.readFileSync(settings)) : {}
  if (Object.keys(test).length && (test.PAID_RABBIT_PUBLISH_URL !== endpoint || !test.PAID_RABBIT_USER || !test.PAID_RABBIT_PASSWORD)) {
    throw new Error('Expected a complete test-only client file')
  }
  const common = {BUSINESS_ENVIRONMENT:'test', PAID_RABBIT_PUBLISH_URL:endpoint}
  for (const name of ['.env.example','.env']) {
    const file = path.join(root,'apps','backend',name)
    if (!fs.existsSync(file)) continue
    const before = fs.readFileSync(file,'utf8')
    if (name === '.env' && /^BUSINESS_ENVIRONMENT=["']?production["']?$/m.test(before)) throw new Error('Local configuration points to production')
    const values = {...common, PAID_RABBIT_USER:name === '.env' ? (test.PAID_RABBIT_USER || '') : '',
      PAID_RABBIT_PASSWORD:name === '.env' ? (test.PAID_RABBIT_PASSWORD || '') : ''}
    if (name === '.env' && !values.PAID_RABBIT_USER) values.PAID_NOTIFICATIONS_ENABLED='false'
    const after = update(before,values)
    if (after !== before) fs.writeFileSync(file,after)
  }
}

module.exports = {update,configure}
if (require.main === module) configure()
