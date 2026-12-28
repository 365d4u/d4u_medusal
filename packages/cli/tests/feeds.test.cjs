const {test} = require('node:test')
const assert = require('node:assert/strict')
const {spawnSync} = require('node:child_process')
const {mkdtempSync,rmSync,writeFileSync} = require('node:fs')
const {tmpdir} = require('node:os')
const {join} = require('node:path')

test('feeds commands use the IAM CLI bridge and validate before requesting',t=>{
  const home = mkdtempSync(join(tmpdir(),'feeds-cli-'))
  t.after(()=>rmSync(home,{recursive:true,force:true}))
  const mock = join(home,'transport.cjs')
  writeFileSync(mock,`
    globalThis.fetch = async (url,init)=>{
      const assert = require('node:assert/strict')
      assert.equal(init.headers.Authorization,'Bearer test-auth')
      assert.ok(init.headers['x-d4u-cli-version'])
      const target = new URL(url)
      assert.equal(target.pathname,'/admin/catalog-cli/'+ 'tracking/feeds/'+init.headers['X-D4U-CLI-Command'].split(' ')[1])
      return Response.json({path:target.pathname,params:Object.fromEntries(target.searchParams),method:init.method,
        command:init.headers['X-D4U-CLI-Command'],body:init.body && JSON.parse(init.body)})
    }`)
  function run(args,code=0) {
    const result = spawnSync(process.execPath,['-r',mock,join(__dirname,'../dist/bin.js'),'feeds',...args,'--json'],
      {env:{...process.env,HOME:home,USERPROFILE:home,D4U_TOKEN:'test-auth',D4U_API_URL:'https://test.invalid'},encoding:'utf8'})
    assert.equal(result.status,code,result.stderr+result.stdout)
    return JSON.parse(result.stdout)
  }
  assert.deepEqual(run(['status']),{path:'/admin/catalog-cli/tracking/feeds/status',params:{},method:'GET',command:'feeds status'})
  assert.deepEqual(run(['audit']).params,{platform:'google',include_custom:'0',limit:'50'})
  assert.deepEqual(run(['audit','--platform','meta','--limit','23','--include-custom']).params,
    {platform:'meta',include_custom:'1',limit:'23'})
  for (const platform of ['google','meta','pinterest'])
    assert.deepEqual(run(['sample',platform]).params,{platform,include_custom:'0',limit:'5'})
  assert.deepEqual(run(['sample','pinterest','--include-custom','--limit','2']).params,
    {platform:'pinterest',include_custom:'1',limit:'2'})
  assert.deepEqual(run(['refresh']),{path:'/admin/catalog-cli/tracking/feeds/refresh',params:{},method:'POST',command:'feeds refresh',body:{}})
  for (const args of [['audit','--platform','other'],['audit','--limit','0'],['sample'],['sample','google','--limit','101'],
    ['refresh','--include-custom'],['status','x']]) assert.ok(run(args,1).error)
})
