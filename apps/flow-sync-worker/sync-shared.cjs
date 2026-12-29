const fs = require('node:fs')
const {resolve} = require('node:path')
const source=resolve(__dirname,'../../packages/contracts/src/flow-product-type.ts')
const target=resolve(__dirname,'src/flow-product-type.ts')
const check=process.argv.includes('--check')
// Standalone releases include the generated file without the monorepo.
if (check && !fs.existsSync(source)) {
  fs.accessSync(target)
} else {
  const content='// AUTO-GENERATED from packages/contracts/src/flow-product-type.ts — DO NOT EDIT DIRECTLY\n'+fs.readFileSync(source,'utf8')
  if (!check) fs.writeFileSync(target,content)
  else if (fs.readFileSync(target,'utf8')!==content) throw new Error('Run npm run sync:shared in apps/flow-sync-worker')
}
