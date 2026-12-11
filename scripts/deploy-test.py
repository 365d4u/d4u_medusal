"""Deploy only /var/www/d4u_medusa and its explicitly named test site/services.
Requires DEPLOY_SSH_PASSWORD. Local secret files are never packaged as public assets.

Use --web-only to build and activate apps/web independently. Set D4U_TEST_WEB_PORT
on both scripts to override 3001. NEXT_PUBLIC_MEDUSA_PUBLISHABLE_KEY defaults to
the existing test storefront's publishable key. --upload-only skips activation.

On a backend deploy, set GOOGLE_OAUTH_CLIENT_IDS to replace the staging audience
list (an empty string clears it). For --web-only, set GOOGLE_OAUTH_CLIENT_ID or
NEXT_PUBLIC_GOOGLE_CLIENT_ID to override the staging web ID for that release.
An explicitly empty web setting disables Google for the release.
"""
import io,os,sys,tarfile,json,shlex,secrets,tempfile
import re
from pathlib import Path
from storefront_release import add_storefront

ROOT=Path(__file__).resolve().parents[1]
REMOTE='/var/www/d4u_medusa'
TEST_DOMAIN = 'testmedusa.365d4u.com'
TEST_BACKEND_PORT = 9055
TEST_ORIGIN = f'https://{TEST_DOMAIN}'
TEST_BACKEND_URL = f'http://127.0.0.1:{TEST_BACKEND_PORT}'
GOOGLE_WEB_KEYS = ('GOOGLE_OAUTH_CLIENT_ID', 'NEXT_PUBLIC_GOOGLE_CLIENT_ID')
GOOGLE_AUDIENCES = 'GOOGLE_OAUTH_CLIENT_IDS'
GOOGLE_CLIENT_ID_PATTERN = re.compile(r'[A-Za-z0-9](?:[A-Za-z0-9-]*[A-Za-z0-9])?\.apps\.googleusercontent\.com')

def valid_google_client_id(value):
    return len(value) <= 256 and GOOGLE_CLIENT_ID_PATTERN.fullmatch(value) is not None

def unpack_backend_release(root, archive, exclude=()):
    retired = [f'apps/backend/{base}/api/{scope}/custom-orders/payment-cards'
               for base in ('src', '.medusa/server/src', '.medusa/server') for scope in ('admin', 'store')]
    options = ''.join(' --exclude=' + shlex.quote(name) for name in exclude)
    return f'cd {shlex.quote(root)} && tar{options} -xzf {shlex.quote(archive)} && rm -rf -- ' + ' '.join(retired)

def connect():
    import paramiko
    c=paramiko.SSHClient();c.load_system_host_keys();c.set_missing_host_key_policy(paramiko.AutoAddPolicy())
    c.connect('38.47.238.242',port=36524,username='root',password=os.environ['DEPLOY_SSH_PASSWORD'],timeout=30)
    c.get_transport().set_keepalive(30)
    return c
def run(c,command):
    _,out,err=c.exec_command(command,timeout=900)
    result=out.read().decode();error=err.read().decode()
    if out.channel.recv_exit_status():raise RuntimeError(error[-2000:]+result[-2000:])
    return result
def upload(c,include_build=False):
    package=ROOT/'.private/deploy.tar.gz'
    with tarfile.open(package,'w:gz') as tar:
        for base,dirs,files in os.walk(ROOT/'apps/backend'):
            dirs[:]=[d for d in dirs if d not in ['node_modules','.git','.next'] and (d!='.medusa' or include_build)]
            for name in files:
                if name.startswith('.env') or name.endswith('.log'):continue
                file=Path(base)/name
                tar.add(file,arcname=file.relative_to(ROOT).as_posix())
        add_storefront(tar, ROOT)
        if '--history' in sys.argv and (ROOT/'.private/history').exists():tar.add(ROOT/'.private/history',arcname='shared/history')
    s=c.open_sftp();s.put(str(package),REMOTE+'/deploy.tar.gz');s.close()
    run(c,unpack_backend_release(REMOTE, 'deploy.tar.gz') + ' && chmod 700 shared/history')

def preserve_media_environment(local, remote, names, prefixes=()):
    def is_media(name):
        return name in names or name.startswith(prefixes)

    if any(is_media(name) for name in remote):
        local = {name: value for name, value in local.items() if not is_media(name)}
        local.update({name: value for name, value in remote.items() if is_media(name)})
    return local

def custom_environment(local, remote):
    # A missing channel on the host stays disabled even when a developer enabled it locally.
    channels = ('CUSTOM_ORDER_WEBHOOK_URL', 'CUSTOM_ORDER_WEBHOOK_SECRET', 'CUSTOM_ORDER_AMQP_URL',
                'CUSTOM_ORDER_AMQP_QUEUE', 'CUSTOM_ORDER_EMAIL_ENABLED', 'CRM_INTEGRATION_SECRET', 'CRM_INTEGRATION_ENABLED')
    merged = {key: value for key, value in local.items() if key not in channels}
    for key in (*channels, 'CUSTOM_STOREFRONT_URL', 'PUBLIC_BACKEND_URL', GOOGLE_AUDIENCES):
        if key in remote:
            merged[key] = remote[key]
    return merged

def environments(c):
    saved=json.loads((ROOT/'.private/deployment.json').read_text())
    if 'redis_password' not in saved:
        saved['redis_password']=secrets.token_hex(32)
        (ROOT/'.private/deployment.json').write_text(json.dumps(saved))
    def parse(text):return dict(line.split('=',1) for line in text.splitlines() if '=' in line and not line.startswith('#'))
    backend=parse((ROOT/'apps/backend/.env').read_text())
    for field in ('PAID_RABBIT_USER','PAID_RABBIT_PASSWORD','PAID_RABBIT_PUBLISH_URL'):
        backend.pop(field, None)
    backend.update(BUSINESS_ENVIRONMENT='test', PAID_RABBIT_PUBLISH_URL='https://medusa.365d4u.com/v1/order-paid-test')
    backend.update(NODE_ENV='production',BUSINESS_ENVIRONMENT='test',HOST='127.0.0.1',PORT=str(TEST_BACKEND_PORT),DATABASE_URL='postgres://d4u_medusa_app:'+saved['database_password']+'@127.0.0.1:5432/d4u_medusa',REDIS_URL='redis://:'+saved['redis_password']+'@127.0.0.1:6389/0',WORDPRESS_IMPORT_FILE=REMOTE+'/shared/medusa-import.json',WORDPRESS_HISTORY_DIR=REMOTE+'/shared/history',STORE_CORS=TEST_ORIGIN,ADMIN_CORS=TEST_ORIGIN,AUTH_CORS=TEST_ORIGIN,STOREFRONT_URL=TEST_ORIGIN,PUBLIC_BACKEND_URL=TEST_ORIGIN)
    backend['CUSTOM_STOREFRONT_URL'] = backend['STOREFRONT_URL']
    frontend=parse((ROOT/'apps/storefront/.env').read_text())
    frontend.pop('REVIEW_MEDIA_DIR',None)
    frontend.update(NODE_ENV='production',BUSINESS_ENVIRONMENT='test',PORT='8100',HOST='127.0.0.1',COOKIE_SECURE='true',MEDUSA_BACKEND_URL=TEST_BACKEND_URL,PAYPAL_CLIENT_ID=backend.get('PAYPAL_CLIENT_ID',''),OCEAN_ENVIRONMENT=backend.get('OCEAN_ENVIRONMENT','sandbox'))
    with c.open_sftp() as s:
        def remote_environment(app):
            try:
                with s.file(f'{REMOTE}/apps/{app}/.env') as source:
                    return parse(source.read().decode('utf-8-sig'))
            except FileNotFoundError:
                return {}

        remote_backend = remote_environment('backend')
        backend = custom_environment(backend, remote_backend)
        if GOOGLE_AUDIENCES in os.environ:
            audiences = os.environ[GOOGLE_AUDIENCES]
            if audiences and not all(valid_google_client_id(v) for v in re.split(r' *, *', audiences)):
                raise ValueError('Invalid GOOGLE_OAUTH_CLIENT_IDS override')
            backend[GOOGLE_AUDIENCES] = audiences
        backend = preserve_media_environment(backend, remote_backend,
            {'MEDUSA_MEDIA_PROVIDER', 'MEDUSA_NONMEDIA_PROVIDER'}, ('R2_',))
        backend = {name: value for name, value in backend.items() if not name.startswith('COS_')}
        backend['MEDUSA_MEDIA_PROVIDER'] = 'r2'
        if not all(backend.get(name) for name in ('R2_ENDPOINT', 'R2_BUCKET', 'R2_ACCESS_KEY_ID', 'R2_SECRET_ACCESS_KEY')):
            raise RuntimeError('Test Medusa requires its existing R2 credentials before deployment')
        frontend = preserve_media_environment(frontend, remote_environment('storefront'),
            {'LEGACY_REVIEW_MEDIA_BASE_URL', 'LEGACY_REVIEW_MEDIA_FILES'})
        frontend.pop('COS_MEDIA_BASE_URL', None)
        for name,data in [('backend',backend),('storefront',frontend)]:
            file=REMOTE+'/apps/'+name+'/.env'
            with s.file(file,'w') as f:f.write('\n'.join(k+'='+v for k,v in data.items())+'\n')
            s.chmod(file,0o600)

def infrastructure(c):
    saved=json.loads((ROOT/'.private/deployment.json').read_text())
    run(c,f'id d4umedusa >/dev/null 2>&1 || useradd --system --home {REMOTE} --shell /usr/sbin/nologin d4umedusa')
    run(c,f'mkdir -p {REMOTE}/shared/redis && chown d4umedusa:d4umedusa {REMOTE}/shared/redis')
    redis=f'bind 127.0.0.1\nport 6389\nprotected-mode yes\nrequirepass {saved["redis_password"]}\ndir {REMOTE}/shared/redis\nappendonly yes\nmaxmemory 192mb\nmaxmemory-policy noeviction\ndaemonize no\n'
    s=c.open_sftp()
    with s.file(REMOTE+'/shared/redis.conf','w') as f:f.write(redis)
    s.chmod(REMOTE+'/shared/redis.conf',0o600)
    from paid_queue_config import install_client
    install_client(s, lambda command: run(c, command), 'test')
    definitions={
        'd4u-medusa-redis':('Dedicated Medusa Redis',REMOTE+'/shared','/usr/bin/redis-server '+REMOTE+'/shared/redis.conf',''),
        'd4u-medusa-backend':('365D4U Medusa Backend',REMOTE+'/apps/backend/.medusa/server','/usr/bin/node '+REMOTE+f'/apps/backend/node_modules/@medusajs/cli/cli.js start --host 127.0.0.1 --port {TEST_BACKEND_PORT}',REMOTE+'/apps/backend/.env'),
        'd4u-medusa-storefront':('365D4U Storefront',REMOTE+'/apps/storefront','/usr/bin/node src/server.mjs',REMOTE+'/apps/storefront/.env'),
    }
    for name,(description,cwd,command,env) in definitions.items():
        service=f'[Unit]\nDescription={description}\nAfter=network.target postgresql.service d4u-medusa-redis.service\n\n[Service]\nType=simple\nUser=d4umedusa\nGroup=d4umedusa\nWorkingDirectory={cwd}\nExecStart={command}\nRestart=on-failure\nRestartSec=5\nTimeoutStopSec=30\nUMask=0077\nNoNewPrivileges=true\nPrivateTmp=true\n'
        if name=='d4u-medusa-redis':service=service.replace(' d4u-medusa-redis.service','')
        if env:service+=f'EnvironmentFile={env}\n'
        service+='\n[Install]\nWantedBy=multi-user.target\n'
        with s.file('/etc/systemd/system/'+name+'.service','w') as f:f.write(service)
    s.close()
    run(c,f'chown d4umedusa:d4umedusa {REMOTE}/shared/redis.conf && systemctl daemon-reload && systemctl enable --now d4u-medusa-redis')

def web_port(value=None):
    port = int(os.environ.get('D4U_TEST_WEB_PORT', '3001') if value is None else value)
    if not 1 <= port <= 65535:
        raise ValueError('Invalid D4U_TEST_WEB_PORT')
    return port

def package_web(archive):
    web = ROOT / 'apps/web'
    with tarfile.open(fileobj=archive, mode='w:gz') as tar:
        for name in ('package.json', 'package-lock.json', 'next.config.ts', 'tsconfig.json', 'postcss.config.mjs'):
            tar.add(web / name, arcname=name)
        for name in ('src', 'public'):
            for file in sorted((web / name).rglob('*')):
                if file.is_file() and not file.name.startswith('.'):
                    tar.add(file, arcname=file.relative_to(web))

def read_cookie_secret(sftp, path):
    try:
        with sftp.file(path, 'r') as source:
            contents = source.read()
    except FileNotFoundError:
        return None
    if isinstance(contents, bytes):
        contents = contents.decode('utf-8')
    for line in reversed(contents.splitlines()):
        if line.startswith('STOREFRONT_COOKIE_SECRET='):
            value = line.partition('=')[2]
            if value.startswith('"') and value.endswith('"'):
                return re.sub(r'\\(["\\`$])', r'\1', value[1:-1])
            return value.strip("'")
    return None

def validate_cookie_secret(value):
    if not isinstance(value, str) or len(value.strip()) < 32 or any(ord(c) < 32 or ord(c) == 127 for c in value):
        raise ValueError('STOREFRONT_COOKIE_SECRET must contain at least 32 characters on one line')
    return value

def unit_environment_files(sftp, unit, *roots):
    try:
        with sftp.file('/etc/systemd/system/' + unit, 'r') as service:
            contents = service.read()
    except FileNotFoundError:
        return []
    if isinstance(contents, bytes):
        contents = contents.decode('utf-8')
    return [path for path in re.findall(r'^EnvironmentFile=-?([^\r\n]+)$', contents, re.M)
            if any(path.startswith(root + '/') for root in roots) and '..' not in Path(path).parts]

def provision_web_secret(c, sftp, root, release, unit):
    runtime = root + '/storefront-cookie.env'
    supplied = os.environ.get('STOREFRONT_COOKIE_SECRET')
    existing = read_cookie_secret(sftp, runtime)
    if supplied is None and existing is not None:
        validate_cookie_secret(existing)
        sftp.chmod(runtime, 0o600)
        return runtime
    # Upgrade a release whose existing unit already points to a private env file.
    if supplied is None:
        for path in unit_environment_files(sftp, unit, root):
            candidate = read_cookie_secret(sftp, path)
            if candidate is not None:
                existing = candidate
    value = validate_cookie_secret(supplied if supplied is not None else existing if existing is not None else secrets.token_hex(32))
    # Stage outside the release tree, private from the moment of creation.
    staged = runtime + '.' + release.rsplit('/', 1)[-1]
    run(c, f'install -m 600 /dev/null {staged}')
    try:
        quoted = re.sub(r'(["\\`$])', r'\\\1', value)
        with sftp.file(staged, 'w') as target:
            target.write(f'STOREFRONT_COOKIE_SECRET="{quoted}"\n')
        sftp.chmod(staged, 0o600)
        install = f'mv -f -- {staged} {runtime}'
        if supplied is None:
            # First deployments converge even if a prior install left an empty file.
            install = f"if ! grep -qs '^STOREFRONT_COOKIE_SECRET=' {runtime}; then {install}; fi"
        run(c, f'flock {runtime}.lock sh -c {shlex.quote(install)}')
        sftp.chmod(runtime, 0o600)
        validate_cookie_secret(read_cookie_secret(sftp, runtime))
    finally:
        run(c, f'rm -f -- {staged}')
    return runtime

def web_upload_settings(c):
    # Filter on the host so storage credentials never enter the web release.
    selected = run(c, f"awk '/^(MEDUSA_)?R2_(ENDPOINT|BUCKET|PREFIX)=/' {REMOTE}/apps/backend/.env")
    settings = {}
    for line in selected.splitlines():
        key, _, value = line.partition('=')
        value = value.strip()
        if value[:1] in ('"', "'") and value.endswith(value[0]):
            value = value[1:-1]
        settings[key] = value

    def setting(name):
        values = {settings[key] for key in ('MEDUSA_R2_' + name, 'R2_' + name) if key in settings}
        if len(values) != 1:
            raise ValueError('Missing or conflicting backend R2 ' + name)
        return values.pop()

    endpoint = setting('ENDPOINT')
    match = re.fullmatch(r'(?:https://)?([a-z0-9][a-z0-9-]*\.r2\.cloudflarestorage\.com)(?::443)?/?',
                         endpoint, flags=re.ASCII | re.IGNORECASE)
    if not match:
        raise ValueError('Invalid backend R2 endpoint')
    bucket = setting('BUCKET')
    prefix = setting('PREFIX').strip('/')
    if not re.fullmatch(r'[a-z0-9][a-z0-9-]{1,61}[a-z0-9]', bucket):
        raise ValueError('Invalid backend R2 bucket')
    if not all(re.fullmatch(r'[A-Za-z0-9_-][A-Za-z0-9._-]*', part) for part in prefix.split('/')):
        raise ValueError('Invalid backend R2 prefix')
    return 'https://' + match[1].lower(), f'/{bucket}/{prefix}/pending-video/'

def google_settings(lines, keys):
    settings = {}
    for line in lines:
        key, separator, value = line.removeprefix('\ufeff').removesuffix('\r\n').removesuffix('\n').partition('=')
        if separator and key in keys:
            if len(value) >= 2 and value[0] in ('"', "'") and value.endswith(value[0]):
                value = value[1:-1]
            settings[key] = value
    return settings

def remote_google_settings(c, path, keys):
    # Select only the requested fields on the host, including for shared private files.
    path = shlex.quote(path)
    pattern = '|'.join(keys)
    try:
        selected = run(c, f"if [ -f {path} ]; then awk '/^(\ufeff)?({pattern})=/' {path}; fi")
    except RuntimeError:
        # run() includes partial stdout on failure, which can contain assignments.
        raise RuntimeError('Could not read staging Google settings') from None
    return google_settings(io.StringIO(selected), keys)

def google_web_setting(settings):
    for key in GOOGLE_WEB_KEYS:
        value = settings.get(key)
        if value:
            if not valid_google_client_id(value):
                raise ValueError('Invalid ' + key)
            return value
    # A declared, empty setting disables the lower-priority fallbacks.
    return '' if any(key in settings for key in GOOGLE_WEB_KEYS) else None

def web_google_client_id(c, sftp, root, unit):
    explicit = google_web_setting(os.environ)
    if explicit is not None:
        return explicit
    # Stable Next config can update an ID previously written into a versioned release.
    for filename in ('.env.production.local', '.env.local', '.env.production', '.env'):
        value = google_web_setting(remote_google_settings(c, root + '/' + filename, GOOGLE_WEB_KEYS))
        if value is not None:
            return value
    active = {}
    for path in unit_environment_files(sftp, unit, root, REMOTE + '/shared'):
        active.update(remote_google_settings(c, path, GOOGLE_WEB_KEYS))
    value = google_web_setting(active)
    if value is not None:
        return value
    backend = remote_google_settings(c, REMOTE + '/apps/backend/.env', (GOOGLE_AUDIENCES,))
    for candidate in re.split(r' *, *', backend.get(GOOGLE_AUDIENCES, '')):
        if valid_google_client_id(candidate):
            return candidate
    try:
        with (ROOT / 'apps/web/.env.local').open(encoding='utf-8-sig', newline='\n') as source:
            local = google_settings(source, GOOGLE_WEB_KEYS)
    except FileNotFoundError:
        return None
    return google_web_setting(local)

def deploy_web(c, upload_only=False):
    port = web_port()
    root = REMOTE + '/apps/web'
    release = root + '/releases/' + secrets.token_hex(8)
    unit = 'd4u-medusa-web.service'
    with c.open_sftp() as s:
        key = os.environ.get('NEXT_PUBLIC_MEDUSA_PUBLISHABLE_KEY')
        if not key:
            with s.file(REMOTE + '/apps/storefront/.env') as f:
                for line in f.read().decode('utf-8-sig').splitlines():
                    if line.startswith('MEDUSA_PUBLISHABLE_KEY='):
                        key = line.partition('=')[2].strip().strip('"\'')
        if not key or not key.startswith('pk_') or not key.isascii() or not key.replace('_', '').replace('-', '').isalnum():
            raise ValueError('Provide the staging NEXT_PUBLIC_MEDUSA_PUBLISHABLE_KEY')
        upload_origin, upload_prefix = web_upload_settings(c)
        google_id = web_google_client_id(c, s, root, unit)
        run(c, f'mkdir -p {release}')
        with tempfile.TemporaryFile() as archive:
            package_web(archive)
            archive.seek(0)
            s.putfo(archive, release + '/source.tar.gz')
        with s.file(release + '/.env.production.local', 'w') as f:
            f.write(f'NODE_ENV=production\nAPP_ORIGIN={TEST_ORIGIN}\nNEXT_PUBLIC_SITE_URL={TEST_ORIGIN}\n'
                    f'MEDUSA_BACKEND_URL={TEST_BACKEND_URL}\nNEXT_PUBLIC_MEDUSA_BACKEND_URL={TEST_ORIGIN}\n'
                    f'NEXT_PUBLIC_MEDUSA_PUBLISHABLE_KEY={key}\nPORT={port}\n'
                    f'R2_UPLOAD_ORIGIN={upload_origin}\nR2_UPLOAD_PATH_PREFIX={upload_prefix}\n'
                    f'NEXT_PUBLIC_R2_UPLOAD_ORIGIN={upload_origin}\nNEXT_PUBLIC_R2_UPLOAD_PATH_PREFIX={upload_prefix}\n')
            if google_id:
                for name in GOOGLE_WEB_KEYS:
                    f.write(f'{name}={google_id}\n')
        run(c, f'cd {release} && tar -xzf source.tar.gz && rm source.tar.gz && chown -R d4umedusa:d4umedusa {release}')
        # Build before changing the running unit; Next embeds NEXT_PUBLIC_* at build time.
        run(c, f'cd {release} && runuser -u d4umedusa -- npm ci --cache .npm-cache --include=dev --no-audit --no-fund 2>&1'
               ' && runuser -u d4umedusa -- npm run build 2>&1')
        if upload_only:
            print('Prepared web release ' + release)
            return
        runtime = provision_web_secret(c, s, root, release, unit)
        # A shared runtime file may still declare an ID for a disabled release.
        unset_google = '' if google_id else 'UnsetEnvironment=' + ' '.join(GOOGLE_WEB_KEYS) + '\n'
        with s.file('/etc/systemd/system/' + unit, 'w') as f:
            f.write(f'''[Unit]
Description=365D4U custom order storefront
After=network.target

[Service]
User=d4umedusa
Group=d4umedusa
WorkingDirectory={release}
EnvironmentFile={runtime}
EnvironmentFile={release}/.env.production.local
{unset_google}ExecStart=/usr/bin/node node_modules/next/dist/bin/next start --hostname 127.0.0.1 --port {port}
Restart=on-failure
RestartSec=5
NoNewPrivileges=true
PrivateTmp=true

[Install]
WantedBy=multi-user.target
''')
    run(c, f'systemctl daemon-reload && systemctl enable {unit} && systemctl restart {unit}'
           f' && curl -fsS --retry 10 --retry-connrefused --retry-delay 1 -o /dev/null http://127.0.0.1:{port}/account/custom-orders'
           f" && curl -fsS -H 'Cookie: d4u_web_cart_v1=readiness' -o /dev/null http://127.0.0.1:{port}/account/api/cart")
    print('Activated web release ' + release)

if __name__=='__main__':
    sys.stdout.reconfigure(encoding='utf8')
    c=connect()
    try:
        if '--web-only' in sys.argv:
            deploy_web(c, '--upload-only' in sys.argv)
            sys.exit(0)
        upload(c,'--build' in sys.argv);environments(c)
        infrastructure(c)
        print('Uploaded application and private configuration')
        if '--upload-only' in sys.argv:sys.exit(0)
        print(run(c,f'cd {REMOTE}/apps/backend && npm install --no-audit --no-fund > {REMOTE}/npm-install.log 2>&1 && nohup sh -c "npx medusa exec ./src/scripts/configure-store.ts && npx medusa exec ./src/scripts/import-history.ts" > {REMOTE}/import-history.log 2>&1 < /dev/null &'))
    finally:c.close()
