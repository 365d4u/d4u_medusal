'use strict'
const fs = require('node:fs')
const path = require('node:path')
const {spawn} = require('node:child_process')
const {parse} = require('../apps/backend/node_modules/dotenv')
const root = path.resolve(__dirname, '..')
const protectedFile = path.join(root,'.private','medusa-test-client.env')
const test = fs.existsSync(protectedFile) ? parse(fs.readFileSync(protectedFile,'utf8')) : {}
const env = {...process.env, BUSINESS_ENVIRONMENT:'test', PAID_RABBIT_PUBLISH_URL:'https://medusa.365d4u.com/v1/order-paid-test',
  PAID_RABBIT_USER:test.PAID_RABBIT_USER || '', PAID_RABBIT_PASSWORD:test.PAID_RABBIT_PASSWORD || ''}
if (!env.PAID_RABBIT_USER || !env.PAID_RABBIT_PASSWORD) env.PAID_NOTIFICATIONS_ENABLED = 'false'
const child = spawn(process.execPath,[process.env.npm_execpath,'run','dev'],{cwd:path.join(root,'apps','backend'),env,stdio:'inherit'})
child.on('error',()=>process.exit(1))
child.on('exit',code=>process.exit(code ?? 1))
