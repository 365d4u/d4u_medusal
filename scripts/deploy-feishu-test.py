"""Publish only SSO and invoice UI changes to the test host; preserve all payment settings."""
import hashlib,io,json,runpy,secrets,shlex,subprocess,tarfile,time
from pathlib import Path

ROOT=Path(__file__).resolve().parents[1]
REMOTE='/var/www/d4u_medusa'

BACKEND_ENTRIES = [
    'medusa-config.ts', 'instrumentation.ts', 'src/api/middlewares.ts', 'src/modules/feishu-auth/index.ts',
    'src/api/store/staff/session/route.ts', 'src/api/store/staff/invoices/route.ts',
    'src/modules/customer-emailpass/index.ts', 'src/api/admin/staff-access/route.ts',
    'src/api/admin/staff-access/me/route.ts', 'src/scripts/initialize-staff-access.ts',
]

def backend_release_files():
    backend = Path('apps/backend')
    sources = json.loads(subprocess.check_output(
        ['node', 'scripts/feishu-release-dependencies.cjs', *BACKEND_ENTRIES], cwd=ROOT/backend, text=True))
    compiled = [Path(name).with_suffix('.js') if name.endswith('.ts') else Path(name) for name in sources]
    return [backend/name for name in sources] + [backend/'.medusa/server'/name for name in compiled]

def package_release(package):
    backend = Path('apps/backend')
    server = backend/'.medusa/server'
    files = set(backend_release_files())
    files.update(p.relative_to(ROOT) for p in (ROOT/backend/'src/admin').rglob('*.tsx'))
    admin = ROOT/server/'public/admin'
    files.add(server/'public/admin/index.html')
    files.update(p.relative_to(ROOT) for p in admin.rglob('*') if p.is_file())
    files.update(Path('apps/storefront')/name for name in (
        'src/feishu-login.mjs','src/server.mjs','src/invoice-routes.mjs','public/assets/invoice-builder.js','templates/invoice-builder.html'))
    # A partial update can activate this Admin build only on a matching API/runtime.
    baseline = {backend/'package-lock.json'}
    baseline.update(p.relative_to(ROOT) for p in (ROOT/server/'src').rglob('*.js') if 'admin' != p.relative_to(ROOT/server/'src').parts[0])
    with tarfile.open(package, 'w:gz') as tar:
        for file in sorted(files):
            tar.add(ROOT/file, arcname=file.as_posix(), recursive=False)
        manifest = ''.join(hashlib.sha256((ROOT/file).read_bytes()).hexdigest() + '  ' + file.as_posix() + '\n'
                           for file in sorted(baseline - files)).encode()
        entry = tarfile.TarInfo('feishu-baseline.sha256')
        entry.size = len(manifest)
        tar.addfile(entry, io.BytesIO(manifest))

def preflight_command(stage, archive, live):
    candidate = shlex.quote(stage)
    live = shlex.quote(live)
    server = candidate + '/apps/backend/.medusa/server'
    return (f'mkdir -p {candidate} && tar -xzf {shlex.quote(archive)} -C {candidate}'
            f' && cd {live} && sha256sum --quiet -c {candidate}/feishu-baseline.sha256'
            f' && ln -s {live}/apps/backend/node_modules {candidate}/apps/backend/node_modules'
            f' && cd {server} && node -e "require(\'./instrumentation\').register(); require(\'./src/api/middlewares\'); require(\'./src/scripts/initialize-staff-access\')"')

def test_nginx_config(client=None):
    nginx = runpy.run_path(str(ROOT/'scripts/configure-nginx.py'))
    config = nginx['render_test_config']()
    if client is not None:
        nginx['validate_test_config'](client, config)
    return config

def main():
    import requests
    cfg=json.loads((ROOT/'.private/feishu-test.json').read_text(encoding='utf8'))
    subprocess.run(['npm','run','build'], cwd=ROOT/'apps/backend', check=True)
    package=ROOT/'.private/feishu-test-release.tar.gz'
    package_release(package)
    deploy=runpy.run_path(str(ROOT/'scripts/deploy-test.py'))
    c=deploy['connect']();s=c.open_sftp()
    try:
        conf=test_nginx_config(c)
        stamp=time.strftime('%Y%m%d-%H%M%S')+'-'+secrets.token_hex(4);backup=REMOTE+'/shared/backups/feishu-'+stamp
        archive = backup + '/release.tar.gz'
        deploy['run'](c, 'mkdir -p ' + backup)
        s.put(str(package), archive)
        deploy['run'](c, preflight_command(backup + '/candidate', archive, REMOTE))
        deploy['run'](c,'mkdir -p '+backup+' && cp -a '+REMOTE+'/apps/backend/.env '+backup+'/backend.env && cp -a '+REMOTE+'/apps/storefront/.env '+backup+'/storefront.env && cp -a /etc/nginx/sites-available/testmedusa.365d4u.com.conf '+backup+'/nginx.conf')
        # Back up current files affected by this release, including existing Admin assets.
        paths=['apps/backend/medusa-config.ts','apps/backend/instrumentation.ts','apps/backend/src','apps/backend/.medusa/server/medusa-config.js','apps/backend/.medusa/server/instrumentation.js','apps/backend/.medusa/server/src','apps/backend/.medusa/server/public/admin','apps/storefront/src','apps/storefront/public/assets/invoice-builder.js','apps/storefront/templates/invoice-builder.html']
        deploy['run'](c,'cd '+REMOTE+' && tar -czf '+backup+'/files.tar.gz '+' '.join(paths))
        # Database backup precedes credential migration and permission bootstrap.
        bootstrap=json.loads((ROOT/'.private/admin-access.json').read_text(encoding='utf8'))
        helper="""require('dotenv').config({path:'../../.env'});
const fs=require('fs'),cp=require('child_process');
const backup=%s;
const dump=cp.spawnSync('pg_dump',['--dbname='+process.env.DATABASE_URL,'--format=custom','--file='+backup+'/database.dump'],{encoding:'utf8'});
if(dump.status!==0)throw new Error('Database backup failed; no access settings changed');
fs.chmodSync(backup+'/database.dump',0o600);
console.log('Database backup complete');
""" % json.dumps(backup)
        helper_path=REMOTE+'/apps/backend/.medusa/server/staff-backup.cjs'
        with s.open(helper_path,'w') as out:out.write(helper)
        deploy['run'](c,'cd '+REMOTE+'/apps/backend/.medusa/server && node staff-backup.cjs')
        s.remove(helper_path)
        deploy['run'](c, deploy['unpack_backend_release'](REMOTE, archive, exclude=('feishu-baseline.sha256',)))
        helper="require('dotenv').config({path:'../../.env'});process.env.STAFF_BOOTSTRAP_EMAIL="+json.dumps(bootstrap['email'])+";require('./src/scripts/initialize-staff-access').default().then(()=>process.exit(0)).catch(()=>{console.error('Staff access bootstrap failed');process.exit(1)});"
        helper_path=REMOTE+'/apps/backend/.medusa/server/staff-bootstrap.cjs'
        with s.open(helper_path,'w') as out:out.write(helper)
        deploy['run'](c,'cd '+REMOTE+'/apps/backend/.medusa/server && node staff-bootstrap.cjs')
        s.remove(helper_path)
        cfg.setdefault('bridge_secret',secrets.token_hex(32))
        (ROOT/'.private/feishu-test.json').write_text(json.dumps(cfg),encoding='utf8')
        for app in ['backend','storefront']:
            target=REMOTE+'/apps/'+app+'/.env';old=s.open(target).read().decode()
            values={'FEISHU_ENABLED':'true','FEISHU_APP_ID':cfg['app_id'],'FEISHU_BRIDGE_SECRET':cfg['bridge_secret'],'STOREFRONT_URL':'https://testmedusa.365d4u.com'}
            if app=='backend':values.update(STAFF_ACCESS_ENABLED='true',FEISHU_DEFAULT_ROLE=cfg.get('default_role','assigned'),FEISHU_ADMIN_IDENTITIES=json.dumps(cfg.get('admin_identities',[])),FEISHU_APP_SECRET=cfg['app_secret'],FEISHU_TENANT_KEY=cfg.get('tenant_key',''),FEISHU_INVOICE_ACCESS=cfg.get('invoice_access','allowlist'),FEISHU_INVOICE_ALLOWLIST=json.dumps(cfg.get('invoice_allowlist',[])),FEISHU_ADMIN_BINDINGS=json.dumps(cfg.get('admin_bindings',{})))
            lines=[line for line in old.splitlines() if line.split('=',1)[0] not in values]
            # JSON escapes are not interpreted by dotenv for nested JSON values.
            def encode(value):
                value=str(value)
                return "'"+value+"'" if '"' in value else json.dumps(value)
            with s.open(target,'w') as out:out.write('\n'.join(lines+[key+'='+encode(value) for key,value in values.items()])+'\n')
            s.chmod(target,0o600)
        with s.open('/etc/nginx/sites-available/testmedusa.365d4u.com.conf','w') as out:out.write(conf)
        deploy['run'](c,'nginx -t && systemctl reload nginx && systemctl restart d4u-medusa-backend d4u-medusa-storefront')
        for attempt in range(30):
            try:
                if requests.get('https://testmedusa.365d4u.com/health',timeout=5).status_code==200:break
            except requests.RequestException:pass
            time.sleep(2)
        else:raise RuntimeError('Test service did not become healthy')
        print(json.dumps({'deployed':'testmedusa.365d4u.com','app_id':cfg['app_id'],'tenant_configured':bool(cfg.get('tenant_key')),'invoice_access':cfg.get('invoice_access','allowlist'),'default_staff_role':cfg.get('default_role','assigned'),'administrator_identity_count':len(cfg.get('admin_identities',[])),'backup':backup}))
    finally:s.close();c.close()

if __name__=='__main__':main()
