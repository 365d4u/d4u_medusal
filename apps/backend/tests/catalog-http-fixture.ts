import { once } from 'node:events'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import type { TestContext } from 'node:test'
import { join } from 'node:path'
import { readdirSync, readFileSync } from 'node:fs'
import { closeSharedPools, sharedPool } from '../src/db/pool'
import { createFastifyCoprocess } from '../src/server/core/coprocess'
import { auditQueue } from '../src/modules/staff-iam/audit-queue'
import { iamConfig } from '../src/modules/staff-iam/config'
import { randomToken, seal } from '../src/modules/staff-iam/sessions'
import { cliBearer } from '../src/modules/staff-iam/cli'
import { sha256 } from '../src/modules/payment-shared/security'
import { Migration20261214150000 } from '../src/modules/staff-iam/migrations/Migration20261214150000'
import { Migration20261214210000 } from '../src/modules/staff-iam/migrations/Migration20261214210000'
import { Migration20261216210000 } from '../src/modules/staff-iam/migrations/Migration20261216210000'
import { Migration20261220180000 } from '../src/modules/staff-iam/migrations/Migration20261220180000'
import { Migration20261223054800 } from '../src/modules/category-page/migrations/Migration20261223054800'
import { defaultCategoryPage } from '../src/shared/contracts/category-page'
import { catalogFixture } from './storefront-catalog-fixture'

const pricingSchema = `
  ALTER TABLE price ADD id text, ADD price_list_id text, ADD rules_count int DEFAULT 0,
    ADD min_quantity numeric, ADD max_quantity numeric, ADD raw_amount jsonb;
  ALTER TABLE price_list ADD type text DEFAULT 'sale', ADD status text DEFAULT 'active',
    ADD rules_count int DEFAULT 0, ADD starts_at timestamptz, ADD ends_at timestamptz, ADD deleted_at timestamptz;
  ALTER TABLE price_rule ADD price_id text, ADD attribute text, ADD value text,
    ADD operator text DEFAULT 'eq', ADD deleted_at timestamptz;
  ALTER TABLE price_list_rule ADD price_list_id text, ADD attribute text, ADD value jsonb, ADD deleted_at timestamptz;
  ALTER TABLE price_preference ADD attribute text, ADD value text, ADD is_tax_inclusive boolean, ADD deleted_at timestamptz;`

const src = join(__dirname, '../src')
function files(dir: string): string[] {
  return readdirSync(dir, {withFileTypes:true}).flatMap(entry => {
    const file = join(dir,entry.name)
    return entry.isDirectory() ? files(file) : file.endsWith('.ts') ? [file] : []
  })
}

function apiMethods() {
  const api = join(src, 'api')
  const result = new Set<string>()
  for (const file of files(api).filter(f => f.endsWith('/route.ts'))) {
    const pattern = file.slice(api.length, -'/route.ts'.length).replace(/\[([^/]+?)\]/g, ':$1')
    const source = readFileSync(file,'utf8')
    const exports = [...source.matchAll(/export\s+(?:(?:async\s+)?function\s+|const\s+)(\w+)|export\s*\{([^}]+)\}/g)]
    for (const [, name, group] of exports) {
      const methods = name ? [name] : group.split(',').map(m => m.trim().split(/\s+as\s+/).pop()!)
      for (const method of methods) {
        if (/^(GET|POST|PUT|PATCH|DELETE)$/.test(method)) result.add(method+' '+pattern)
      }
    }
  }
  return result
}

function concrete(path: string) {
  return path.replace(/:\w+/g,'probe')
}

type Headers = Record<string,string>

async function listen(t: TestContext) {
  const flags = { FASTIFY_COPROCESS_ENABLED:'true' }
  const coprocess = createFastifyCoprocess({env:flags,registerShutdown:false,cors:{storeCors:'https://shop.test'}})
  await coprocess.prepare()
  const server = createServer(async (req,res) => {
    let raw = ''
    for await (const chunk of req) raw += chunk
    res.setHeader('x-fallback','true')
    res.end([req.method,req.url,raw].join('|'))
  })
  coprocess.attachToServer(server)
  server.listen(0,'127.0.0.1')
  await once(server,'listening')
  t.after(async () => {
    server.close()
    await once(server,'close')
    await coprocess.close()
  })
  const base = 'http://127.0.0.1:'+(server.address() as AddressInfo).port
  const request = (path:string,headers:Headers={},body?:unknown,method=body===undefined?'GET':'POST') =>
    fetch(base+path,{method,headers:{...(body!==undefined && {'content-type':'application/json'}),...headers},body:JSON.stringify(body)})
  return { flags, request }
}

export function catalogTestEnv(t: TestContext) {
  const previous = process.env
  process.env = {
    PG_RAW_POOL_MAX:previous.PG_RAW_POOL_MAX,
    NODE_ENV:'test', BUSINESS_ENVIRONMENT:'test', STAFF_IAM_ENABLED:'true', STAFF_ACCESS_ENABLED:'true',
    STAFF_IAM_TOKEN_ENCRYPTION_KEY:'x'.repeat(64), STAFF_IAM_UPSTREAM_APP_ID:'app',
    IAM_ISSUER:'https://iam.test/auth', IAM_CLIENT_ID:'ops', IAM_CLIENT_SECRET:'fixture', IAM_SCOPES:'openid profile',
    IAM_RESOURCE:'https://backend.test/resource', IAM_INTERNAL_RESOURCE:'https://iam.test/internal',
    IAM_REDIRECT_URI:'https://backend.test/auth/staff/iam/callback', ANALYTICS_STOREFRONT_ORIGIN:'https://shop.test',
  }
  t.after(async () => { process.env=previous; await closeSharedPools() })
}

async function fixture(t: TestContext, pgUrl?: string) {
  catalogTestEnv(t)
  const {pg,queries} = await catalogFixture(t,2,false,pgUrl)
  if (!pgUrl) t.mock.method(sharedPool(),'connect',async () => ({
    query: async (sql:string,args?:any[]) => {
      const result = await pg.query(sql,args)
      return { ...result, rowCount:result.affectedRows ?? result.rows.length }
    }, release() {},
  }))
  const audit: any[] = []
  t.mock.method(auditQueue,'add',row => { audit.push(row) })
  await pg.exec(pricingSchema+`
    CREATE TABLE "user"(id text PRIMARY KEY,email text,metadata jsonb,deleted_at timestamptz,
      first_name text,last_name text,avatar_url text,created_at timestamptz,updated_at timestamptz);
    CREATE TABLE api_key(id text,token text,type text,revoked_at timestamptz,deleted_at timestamptz);
    CREATE TABLE publishable_api_key_sales_channel(publishable_key_id text,sales_channel_id text,deleted_at timestamptz);
    INSERT INTO api_key VALUES ('k','pk','publishable'),('empty','empty','publishable');
    INSERT INTO publishable_api_key_sales_channel VALUES ('k','A');
    ALTER TABLE d4u_content_record ADD created_at timestamptz, ADD updated_at timestamptz;
    ALTER TABLE product_category ADD description text;
    ALTER TABLE product_product_option ADD id text;
    ALTER TABLE product_option ADD is_exclusive boolean;
    CREATE TABLE product_product_option_value(product_product_option_id text,product_option_value_id text,deleted_at timestamptz);
    CREATE TABLE d4u_high_custom_pin_placement(scope text,live_items_json jsonb);
    CREATE TABLE product_collection(id text,title text,handle text,deleted_at timestamptz);
    CREATE TABLE store(id text,default_location_id text,deleted_at timestamptz,created_at timestamptz);
    CREATE TABLE stock_location(id text,name text,deleted_at timestamptz);
    INSERT INTO store VALUES ('s','loc');
    INSERT INTO stock_location VALUES ('loc','Warehouse');
    UPDATE sales_channel SET name='365D4U Storefront' WHERE id='A';
    UPDATE product SET thumbnail='https://img.3654u.top/p.png',metadata='{"legacy":{"id":1,"price":25,"is_ready_to_ship":true}}' WHERE id='p1';
    UPDATE product_variant SET manage_inventory=false;
    INSERT INTO product_category VALUES ('cat',NULL,true,false,NULL,'rings','Rings',0);
    INSERT INTO product_category_product VALUES ('p1','cat');
    INSERT INTO product_option VALUES ('opt_1','Color',NULL,true);
    INSERT INTO product_product_option(product_id,product_option_id,id) VALUES ('p1','opt_1','po');
    INSERT INTO product_option_value VALUES ('v','opt_1','Red'),('v2','opt_1','Unassigned');
    INSERT INTO product_product_option_value VALUES ('po','v');
    INSERT INTO product_variant_option VALUES ('vp1','v');
    INSERT INTO price(id,price_set_id,currency_code,amount) VALUES ('p','set-vp1','usd',25.35);
    INSERT INTO product_variant_inventory_item VALUES ('inv','vp1','item',2,NULL),('old','vp1','removed',1,now());
    INSERT INTO d4u_content_record(id,key,payload) VALUES ('rev','product-reviews',
      '{"reviews":[{"id":1,"product_id":"1","status":"approved","email":"hidden"},{"id":2,"parent_id":1,"product_id":"p1","status":"approved"},{"id":3,"product_id":"p1","status":"pending"}]}');
    INSERT INTO d4u_custom_product_spec (id,product_id,deposit_cents,estimated_total_min_cents,updated_by)
      VALUES ('s','p2',700,57500,'staff');`)
  const headers = await catalogStaff(pg)
  await pg.query(`INSERT INTO d4u_category_page_draft(id,category_id,category_handle,draft_json,created_by,updated_by,expires_at)
    VALUES ('cpd_1','cat','rings',$1,'staff','staff',now()+interval '1 day')`,[defaultCategoryPage()])
  return {...await listen(t),pg,queries,...headers,audit}
}

export async function catalogStaff(pg: { query(sql:string,args?:any[]):Promise<unknown>; exec(sql:string):Promise<unknown> }) {
  for (const Migration of [Migration20261214150000,Migration20261214210000,Migration20261216210000,
    Migration20261220180000,Migration20261223054800]) {
    const migration = new Migration(null!,null!)
    await migration.up()
    for (const sql of migration.getQueries()) await pg.query(String(sql))
  }
  await pg.exec(`
    INSERT INTO "user"(id,email) VALUES ('staff','staff@shop.test');
    INSERT INTO d4u_staff_directory_state(upstream_provider,upstream_app_id,directory_fresh,last_trusted_at)
      VALUES ('feishu','app',true,now());
    INSERT INTO d4u_staff_directory_employee(upstream_provider,upstream_app_id,open_id,name,listed)
      VALUES ('feishu','app','staff','Staff',true);
    INSERT INTO d4u_staff_direct_grant VALUES ('feishu','app','staff',false,'{products,category-edit,landing-edit,tracking}');
    INSERT INTO d4u_staff_iam_binding(id,issuer,subject,user_id,upstream_provider,upstream_app_id,upstream_subject,display_name)
      VALUES ('staff','https://iam.test/auth','staff','staff','feishu','app','staff','Staff');`)
  const cfg = iamConfig()
  const sid = randomToken()
  await pg.query(`INSERT INTO d4u_staff_iam_session
    (id,session_token_hash,issuer,subject,iam_session_id,client_id,user_id,access_token_enc,scopes_json,expires_at)
    VALUES ('s',$1,$2,'staff','s','ops','staff',$3,'[]',now()+interval '1 hour')`,
    [sha256(sid),cfg.issuer,seal(cfg.key,'session:s','staff')])
  const admin = {cookie:'d4u_staff_iam_sid='+sid,origin:cfg.appOrigin}
  const version = {'x-d4u-cli-version':'0.17.0'}
  const cli = {...version,authorization:'Bearer '+cliBearer(cfg,sid)}
  return {admin,version,cli}
}

export { apiMethods, concrete, files, fixture, listen, pricingSchema, src }
