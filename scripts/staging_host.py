"""Test host operations. Streamed to Python 3 on the pinned host, never installed.

All subprocess output is private. Only fixed stage names and release IDs cross
back to the client. The lock is on the existing project directory (no lockfile).
"""
import fcntl
import hashlib
import http.client
import json
import os
from pathlib import Path
import platform
import pwd
import re
import secrets
import shutil
import stat
import subprocess
import sys
import tempfile
import time
from urllib.parse import parse_qsl, urlsplit


ROOT = Path('/var/www/d4u_medusa')
ENV = ROOT / 'apps/backend/.env'
COOKIE = ROOT / 'shared/storefront-cookie.env'
DOMAIN = 'testmedusa.365d4u.com'
ORIGIN = 'https://' + DOMAIN
VHOST = Path('/etc/nginx/sites-available') / (DOMAIN + '.conf')
ENABLED = VHOST.parent.parent / 'sites-enabled'
PEERS = {'default', 'cm.365d4u.com', 'test.365d4u.com', 'zerniowatcher.365d4u.com', 'larkocrmsg.custom365d.com'}
USER = 'd4umedusa'
BACKEND = 'd4u-medusa-backend.service'
WEB = 'd4u-medusa-web.service'
UNITS = Path('/etc/systemd/system')
DROPS = UNITS / (BACKEND + '.d')
OVERRIDE = DROPS / '90-d4u-release.conf'
RELAY = Path('/etc/order-paid-relay/medusa-test-client.env')
BACKUPS = Path('/var/backups/d4u-medusa-test')
RELEASE_ID = r'[0-9]{8}T[0-9]{6}Z-[a-f0-9]{12}-[a-f0-9]{6}'
NODE_BIN = '/opt/d4u-node22/bin'
NODE_SHA = '88fd1ce767091fd8d4a99fdb2356e98c819f93f3b1f8663853a2dee9b438068a'
SWAP = Path('/d4u-medusa.swap')
FSTAB = Path('/etc/fstab')
SWAPS = Path('/proc/swaps')
WOO_ENTRIES = ('compat/woo-mobile/auth', 'compat/woo-mobile/orders', 'compat/woo-mobile/order-routes',
               'compat/woo-mobile/handlers', 'compat/woo-mobile/middlewares', 'api/wp-admin/admin-ajax.php/route',
               'api/wp-admin/authorize-application.php/route', 'api/wp-login.php/route', 'api/xmlrpc.php/route',
               'api/wp-json/route', 'api/wp-json/wp/v2/users/me/route', 'api/wp-json/wc/v3/orders/route')
IAM_KEYS = ('IAM_ISSUER', 'IAM_CLIENT_ID', 'IAM_CLIENT_SECRET', 'IAM_RESOURCE', 'IAM_INTERNAL_RESOURCE', 'IAM_SCOPES')
OPTIONAL = ('STAFF_IAM_BOOTSTRAP_SUPER_ADMIN_SUBJECTS', 'STAFF_PASSWORD_LOGIN_ENABLED')
GOOGLE = ('GOOGLE_OAUTH_CLIENT_ID', 'NEXT_PUBLIC_GOOGLE_CLIENT_ID')
FIXED = {
    'CUSTOM_STOREFRONT_URL': ORIGIN, 'CUSTOMER_AUTH_TRUSTED_PROXIES': '127.0.0.1',
    'STAFF_IAM_ENABLED': 'true', 'IAM_REDIRECT_URI': ORIGIN + '/auth/staff/iam/callback',
    'STAFF_IAM_LOGOUT_REDIRECT_URI': ORIGIN + '/app/login',
}


class ValidationError(ValueError):
    """Only literal, non-sensitive reasons are safe for display."""


def require(ok, reason='Validation failed'):
    if not ok:
        raise ValidationError(reason)


def parse_env(text):
    """Read the single-line systemd EnvironmentFile dialect. Never source shell code."""
    values = {}
    for line in text.splitlines():
        if not line.strip() or line.lstrip().startswith(('#', ';')):
            continue
        key, sep, value = line.partition('=')
        key, value = key.strip(), value.strip()
        require(sep and re.fullmatch(r'[a-zA-Z_]\w*', key) and key not in values, 'Ambiguous environment')
        if value.startswith(("'", '"')):
            require(len(value) >= 2 and value[-1] == value[0], 'Unsupported multiline assignment')
            if value[0] == '"':
                value = re.sub(r'\\(["\\$`])', r'\1', value[1:-1])
            else:
                value = value[1:-1]
        else:
            require(not value.endswith('\\'))
            value = re.sub(r'\\(.)', r'\1', value)
        values[key] = value
    return values


def assignment(key, value):
    require(not re.search(r'[\x00-\x1f\x7f]', value), 'Invalid environment value')
    return key + '="' + re.sub(r'(["\\$`])', r'\\\1', value) + '"\n'


def validate_database(value):
    url = urlsplit(value)
    require(url.scheme in ('postgres', 'postgresql') and url.hostname in ('127.0.0.1', 'localhost')
            and url.port == 8432 and url.path == '/d4u_medusa' and not url.fragment
            and all(k in ('sslmode', 'ssl', 'schema', 'application_name') for k, _ in
                    parse_qsl(url.query, keep_blank_values=True)), 'Wrong database')


def validate_origins(values):
    for key in ('ADMIN_CORS', 'AUTH_CORS', 'STORE_CORS', 'STOREFRONT_URL', 'PUBLIC_BACKEND_URL'):
        require(values.get(key) == ORIGIN, 'Wrong test origin')


def merge_backend(text, supplied):
    """Keep every unmodified line verbatim, including comments, quoting and empty values."""
    old = parse_env(text)
    validate_origins(old)
    validate_database(old['DATABASE_URL'])
    changes = dict(FIXED)
    for key, value in FIXED.items():
        if key != 'STAFF_IAM_ENABLED':
            require(not old.get(key) or old[key] == value, 'Unexpected pinned value')
        require(supplied.get(key, value) == value, 'Unexpected explicit override')
    for key in IAM_KEYS:
        changes[key] = old.get(key) or supplied.get(key, '')
        require(changes[key].strip(), 'Missing IAM configuration')
    for key in ('IAM_ISSUER', 'IAM_RESOURCE', 'IAM_INTERNAL_RESOURCE'):
        require(urlsplit(changes[key]).scheme == 'https', 'Invalid IAM origin')
    for key in OPTIONAL:
        if key in supplied:
            changes[key] = supplied[key]
    for key in ('CUSTOMER_AUTH_OTP_SECRET', 'STAFF_IAM_TOKEN_ENCRYPTION_KEY'):
        changes[key] = old.get(key) or secrets.token_hex(32)
    values = {**old, **changes}
    require(values.get('STAFF_PASSWORD_LOGIN_ENABLED', '') in ('', 'true', 'false'))
    subjects = json.loads(values.get('STAFF_IAM_BOOTSTRAP_SUPER_ADMIN_SUBJECTS') or '[]')
    require(isinstance(subjects, list) and all(isinstance(s, str) and s.strip() for s in subjects))
    keys = {values[k].strip() for k in ('JWT_SECRET', 'COOKIE_SECRET', 'CUSTOMER_AUTH_OTP_SECRET',
                                        'STAFF_IAM_TOKEN_ENCRYPTION_KEY')}
    require(len(keys) == 4 and all(len(s) >= 32 for s in keys), 'Weak or reused secrets')
    changed = {k: v for k, v in changes.items() if old.get(k) != v}
    output = ''.join(line for line in text.splitlines(keepends=True)
                     if line.partition('=')[0].strip() not in changed)
    if output and not output.endswith('\n'):
        output += '\n'
    output += ''.join(assignment(k, v) for k, v in changed.items())
    require(parse_env(output) == values, 'Environment round trip failed')
    return output


def web_upload_settings(settings):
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


def web_settings(backend, storefront):
    key = storefront.get('MEDUSA_PUBLISHABLE_KEY', '')
    require(re.fullmatch(r'pk_[a-zA-Z0-9_-]+', key), 'Invalid publishable key')
    origin, prefix = web_upload_settings(backend)
    audiences = backend.get('GOOGLE_OAUTH_CLIENT_IDS', '').split(',')
    google = next((s.strip() for s in audiences if len(s) <= 256 and
                   re.fullmatch(r'[A-Za-z0-9][A-Za-z0-9-]*\.apps\.googleusercontent\.com', s.strip())), '')
    return dict(NODE_ENV='production', PORT='3001', APP_ORIGIN=ORIGIN, NEXT_PUBLIC_SITE_URL=ORIGIN,
                NEXT_PUBLIC_MEDUSA_BACKEND_URL=ORIGIN, MEDUSA_BACKEND_URL='http://127.0.0.1:9055',
                NEXT_PUBLIC_MEDUSA_PUBLISHABLE_KEY=key, R2_UPLOAD_ORIGIN=origin,
                NEXT_PUBLIC_R2_UPLOAD_ORIGIN=origin, R2_UPLOAD_PATH_PREFIX=prefix,
                NEXT_PUBLIC_R2_UPLOAD_PATH_PREFIX=prefix, **dict.fromkeys(GOOGLE, google))


def execute(*args, capture=False, check=True, **kwargs):
    result = subprocess.run(args, stderr=subprocess.DEVNULL, check=check,
                            stdout=subprocess.PIPE if capture else subprocess.DEVNULL, **kwargs)
    return result.stdout.decode().strip() if capture else result.returncode


def atomic(path, data, mode=0o600, owner=None):
    require(not path.is_symlink())
    fd, tmp = tempfile.mkstemp(dir=path.parent)
    try:
        with os.fdopen(fd, 'wb') as stream:
            stream.write(data)
            stream.flush()
            if owner:
                os.fchown(fd, *owner)
            os.fchmod(fd, mode)
            os.fsync(fd)
        os.replace(tmp, path)
    finally:
        Path(tmp).unlink(missing_ok=True)


def identity():
    user = pwd.getpwnam(USER)
    return user.pw_uid, user.pw_gid


def write_cookie():
    require(not COOKIE.is_symlink())
    if COOKIE.exists() and COOKIE.stat().st_size:
        data = COOKIE.read_bytes()
        value = parse_env(data.decode())['STOREFRONT_COOKIE_SECRET']
        require(len(value.strip()) >= 32, 'Invalid storefront cookie secret')
    else:
        data = assignment('STOREFRONT_COOKIE_SECRET', secrets.token_hex(32)).encode()
    atomic(COOKIE, data, owner=identity())


def digest(path):
    return hashlib.sha256(path.read_bytes()).hexdigest()


def peer_manifest():
    entries = {}
    for link in ENABLED.iterdir():
        require(link.is_symlink() and link.is_file())
        if link.resolve() == VHOST:
            continue
        name = link.name.removesuffix('.conf')
        require(name in PEERS and name not in entries)
        entries[name] = [link.name, os.readlink(link), str(link.resolve()), digest(link)]
    require(entries.keys() == PEERS and len(list(ENABLED.iterdir())) == 6, 'Unexpected enabled sites')
    return entries


def target():
    require(os.geteuid() == 0 and ROOT.resolve() == ROOT and ENV.resolve() == ENV
            and VHOST.resolve() == VHOST and COOKIE.parent.resolve() == COOKIE.parent)
    require(VHOST.read_bytes().count(b'server_name testmedusa.365d4u.com;') == 2)
    peer_manifest()
    current = parse_env(ENV.read_text())
    validate_database(current['DATABASE_URL'])
    validate_origins(current)
    require(current['BUSINESS_ENVIRONMENT'] == 'test' and current['NODE_ENV'] == 'production'
            and current['HOST'] == '127.0.0.1' and current['PORT'] == '9055')
    require(execute('systemctl', 'show', BACKEND, '-p', 'User', '--value', capture=True) == USER)
    work = execute('systemctl', 'show', BACKEND, '-p', 'WorkingDirectory', '--value', capture=True)
    require(work.startswith(str(ROOT) + '/') and Path(work).resolve() == Path(work))
    require(DROPS.resolve() == DROPS)
    require(f'EnvironmentFile={ENV}' in (UNITS / BACKEND).read_text())
    require(str(RELAY) in (DROPS / '65-order-paid-relay.conf').read_text() and RELAY.is_file())
    woo = (DROPS / '75-woo-mobile-test.conf').read_text()
    require(re.search(r'''(?m)^\s*Environment\s*=\s*["']?WOO_MOBILE_ENABLED=["']?true["']?\s*$''', woo))
    db = execute('runuser', '-u', 'postgres', '--', 'env', 'PGOPTIONS=-c default_transaction_read_only=on',
                 'psql', '-XAtw', '-h', '/var/run/postgresql', '-p', '8432', '-d', 'd4u_medusa', '-c',
                 "SELECT current_database(),current_setting('port'),current_setting('transaction_read_only')",
                 capture=True)
    require(db == 'd4u_medusa|8432|on', 'Unexpected database')
    return current


def validate_node_bin(node):
    require(re.fullmatch(r'/opt/[A-Za-z0-9_-][A-Za-z0-9._-]*/bin', node), 'Use a dedicated /opt prefix')


def app_command(node, cwd, *args, settings=None, **options):
    uid, gid = identity()
    env = dict(settings or {}, HOME=str(cwd), PATH=node + ':/usr/bin:/bin', LANG='C.UTF-8',
               NEXT_TELEMETRY_DISABLED='1', MEDUSA_DISABLE_TELEMETRY='true')
    return execute(*args, cwd=cwd, env=env, user=uid, group=gid, extra_groups=[], **options)


def check_runtime(node):
    validate_node_bin(node)
    path = Path(node)
    require(path.resolve() == path and (path / 'node').resolve() == path / 'node'
            and (path / 'npm').resolve().is_relative_to(path.parent))
    version = app_command(node, ROOT, node + '/node', '-v', capture=True)
    require(re.fullmatch(r'v\d+\.\d+\.\d+', version)
            and tuple(map(int, version[1:].split('.'))) >= (22, 22, 0))
    app_command(node, ROOT, node + '/npm', '--version')


def prepare_runtime(node):
    validate_node_bin(node)
    dest = Path(node).parent
    require(dest.resolve() == dest and platform.machine() == 'x86_64')
    if not dest.exists():
        with tempfile.TemporaryDirectory(dir=dest.parent) as tmp:
            archive = Path(tmp) / 'node.tar.xz'
            execute('curl', '-fsS', '--proto', '=https', '--max-time', '300', '-o', archive,
                    'https://nodejs.org/dist/v22.22.2/node-v22.22.2-linux-x64.tar.xz')
            require(digest(archive) == NODE_SHA, 'Node archive checksum mismatch')
            execute('tar', '--no-same-owner', '-xJf', archive, '-C', tmp)
            extracted = Path(tmp) / 'node-v22.22.2-linux-x64'
            execute('chmod', '-R', 'a+rX', extracted)
            extracted.rename(dest)
    check_runtime(node)
    prepare_swap()


def prepare_swap():
    fstab = FSTAB
    entry = f'{SWAP} none swap sw 0 0'
    with fstab.open() as stream:
        fcntl.flock(stream, fcntl.LOCK_EX)
        contents = stream.read()
        existing = [s.split() for s in contents.splitlines() if s.split() and s.split()[0] == str(SWAP)]
        require(not existing or existing == [entry.split()], 'Unexpected swap configuration')
        require(not SWAP.is_symlink())
        if not SWAP.exists():
            require(shutil.disk_usage(SWAP.parent).free > 6 * 1024**3)
            with tempfile.TemporaryDirectory(dir=SWAP.parent) as tmp:
                swap = Path(tmp) / 'swap'
                execute('dd', 'if=/dev/zero', f'of={swap}', 'bs=1M', 'count=4096', 'conv=fsync')
                swap.chmod(0o600)
                execute('mkswap', swap)
                os.link(swap, SWAP)
        require(SWAP.is_file() and SWAP.stat().st_uid == os.geteuid() and SWAP.stat().st_size == 4 * 1024**3
                and stat.S_IMODE(SWAP.stat().st_mode) == 0o600)
        def active():
            return any(s.split()[0] == str(SWAP) for s in SWAPS.read_text().splitlines())
        if not active():
            execute('swapon', SWAP)
            require(active())
        if not existing:
            require(fstab.read_text() == contents)
            atomic(fstab, (contents.rstrip('\n') + '\n' + entry + '\n').encode(), stat.S_IMODE(fstab.stat().st_mode))


def record(release):
    require(re.fullmatch(RELEASE_ID, release))
    require(BACKUPS.resolve() == BACKUPS)
    BACKUPS.mkdir(mode=0o700, exist_ok=True)
    require(BACKUPS.stat().st_uid == os.geteuid() and not BACKUPS.stat().st_mode & 0o077)
    folder = BACKUPS / release
    folder.mkdir(mode=0o700)
    (folder / 'sites.json').write_text(json.dumps(peer_manifest(), sort_keys=True))
    return folder


def full_backup(release):
    folder = record(release)
    dump = folder / 'database.dump'
    with dump.open('xb') as out:
        subprocess.run(['runuser', '-u', 'postgres', '--', 'pg_dump', '-w', '-Fc', '-h', '/var/run/postgresql', '-p', '8432',
                        '-d', 'd4u_medusa'], check=True, stdout=out, stderr=subprocess.DEVNULL)
    execute('pg_restore', '--list', dump)
    (folder / 'backend.env').write_bytes(ENV.read_bytes())
    paths = [ROOT / 'apps/backend', ROOT / 'apps/storefront', VHOST, RELAY, UNITS / BACKEND, DROPS]
    for service in (WEB, 'd4u-medusa-storefront.service', 'd4u-medusa-redis.service'):
        paths.extend(p for p in (UNITS / service, UNITS / (service + '.d')) if p.exists())
    if COOKIE.exists():
        paths.append(COOKIE)
    for service in (BACKEND, WEB):
        if (UNITS / service).exists():
            work = Path(execute('systemctl', 'show', service, '-p', 'WorkingDirectory', '--value', capture=True))
            if work.is_relative_to(ROOT / 'releases'):
                app, release, *_ = work.relative_to(ROOT / 'releases').parts
                require(app in ('backend', 'web') and re.fullmatch(RELEASE_ID, release))
                paths.append(ROOT / 'releases' / app / release)
    execute('tar', '-cpf', folder / 'files.tar', *paths)
    execute('tar', '-tf', folder / 'files.tar')
    with (folder / 'SHA256SUMS').open('xb') as out:
        subprocess.run(['sha256sum', 'database.dump', 'files.tar', 'sites.json', 'backend.env'], cwd=folder,
                       stdout=out, stderr=subprocess.DEVNULL, check=True)
    execute('sha256sum', '-c', 'SHA256SUMS', cwd=folder)


def fetch(port, path, content_type=None):
    conn = http.client.HTTPConnection('127.0.0.1', port, timeout=8)
    try:
        conn.request('GET', path, headers={'Host': DOMAIN, 'X-Forwarded-Proto': 'https'})
        response = conn.getresponse()
        require(response.status == 200)
        if content_type:
            require(content_type in response.getheader('Content-Type', ''))
        body = response.read()
        require(body)
        return body
    finally:
        conn.close()


def probe(service, legacy=False):
    if service == BACKEND:
        if legacy:
            fetch(9055, '/health')
        else:
            require(json.loads(fetch(9055, '/ready'))['ready'] is True)
            require(json.loads(fetch(9055, '/auth/staff/iam/config'))['enabled'] is True)
        return
    home = fetch(3001, '/', 'text/html')
    require(b'<html' in home.lower())
    asset = re.search(rb'(?:href|src)="(/_next/static/[^"]+\.(?:js|css)(?:\?[^"]*)?)"', home)
    require(asset)
    path = asset[1].decode()
    fetch(3001, path, 'javascript' if '.js' in path else 'text/css')
    for route in ('/shop', '/account/login'):
        require(b'<html' in fetch(3001, route, 'text/html').lower())
    require(json.loads(fetch(3001, '/account/api/cart', 'application/json'))['cart'] is None)


def restart(service, legacy=False):
    execute('systemctl', 'restart', service)
    for attempt in range(45):
        try:
            probe(service, legacy)
            execute('systemctl', 'is-active', '--quiet', service)
            return
        except (OSError, ValueError, KeyError, http.client.HTTPException):
            if attempt == 44:
                raise
            time.sleep(2)


# Load the heavy providers before the checkout loader's 800 ms database probe.
# Keep the warm module cache and preflight pool in the CLI's own Node process.
BACKEND_WARMUP = (
    "(async () => {"
    " require('./src/modules/r2-file');"
    " require('./src/modules/paypal');"
    " require('./src/modules/oceanpayment');"
    " require('@medusajs/framework');"
    " await require('./src/lib/runtime-preflight').runtimePreflight();"
    " })()"
)


def unit(app, cwd, node):
    path = f'Environment=PATH={node}:/usr/bin:/bin'
    if app == 'backend':
        # With node -e the first argument is argv[1], just as in a direct CLI invocation.
        start = BACKEND_WARMUP + ".then(() => require(process.argv[1]), () => process.exit(1))"
        return f"""[Service]
WorkingDirectory={cwd}/.medusa/server
{path}
ExecStart=
ExecStart={node}/node --max-semi-space-size=64 -e "{start}" {cwd}/node_modules/@medusajs/cli/cli.js start --host 127.0.0.1 --port 9055
"""
    return f"""[Unit]
Description=365D Medusa Web (test)
After=network.target {BACKEND}

[Service]
User={USER}
Group={USER}
WorkingDirectory={cwd}
{path}
EnvironmentFile={COOKIE}
EnvironmentFile={cwd}/.env.production.local
ExecStart={node}/node node_modules/next/dist/bin/next start --hostname 127.0.0.1 --port 3001
Restart=on-failure
RestartSec=5
NoNewPrivileges=true
PrivateTmp=true
UMask=0077

[Install]
WantedBy=multi-user.target
"""


def build(app, release, node, archive, settings):
    check_runtime(node)
    base = ROOT / 'releases' / app
    require(base.resolve() == base)
    for parent in (base.parent, base):
        if not parent.exists():
            parent.mkdir()
            parent.chmod(0o711)
    folder = base / release
    folder.mkdir(mode=0o700)
    os.chown(folder, *identity())
    app_command(node, folder, '/usr/bin/tar', '-xzf', '-', '--no-same-owner', input=archive)
    cwd = folder / 'apps' / app
    if app == 'web':
        data = ''.join(assignment(k, v) for k, v in settings.items())
        atomic(cwd / '.env.production.local', data.encode(), owner=identity())
    npm = node + '/npm'
    stage('npm-ci')
    if app == 'backend':
        # Backend tsc also checks tests that import Playwright from the release root.
        app_command(node, folder, npm, 'ci', '--ignore-scripts', '--include=dev', '--no-audit', '--no-fund')
    app_command(node, cwd, npm, 'ci', '--include=dev', '--no-audit', '--no-fund')
    if app == 'backend':
        stage('check-shared')
        app_command(node, cwd, npm, 'run', 'check:shared')
    stage('npm-build')
    app_command(node, cwd, npm, 'run', 'build', settings=settings)
    if app == 'backend':
        server = cwd / '.medusa/server'
        require((server / 'public/admin/index.html').is_file() and
                (server / 'src/api/auth/staff/iam/config/route.js').is_file() and
                all((server / 'src' / (entry + '.js')).is_file() for entry in WOO_ENTRIES))
        stage('runtime-preflight')
        app_command(node, server, node + '/node', '-e',
                    BACKEND_WARMUP + ".then(() => process.exit(0), () => process.exit(1))",
                    settings=settings, timeout=45)
    else:
        require((cwd / '.next/BUILD_ID').stat().st_size > 0)
    return cwd


def stage(name):
    # A broken SSH output channel must not interrupt recovery.
    try:
        print(name, flush=True)
    except OSError:
        pass


def service_files(kind):
    return {'backend': [ENV, OVERRIDE], 'web': [UNITS / WEB], 'nginx': [VHOST]}[kind]


def snapshot(kind):
    result = {}
    for path in service_files(kind):
        require(not path.is_symlink())
        if path.exists():
            info = path.stat()
            result[path] = (path.read_bytes(), stat.S_IMODE(info.st_mode), (info.st_uid, info.st_gid))
        else:
            result[path] = None
    return result


def fingerprints(files):
    return [hashlib.sha256(item[0]).hexdigest() if item else None for item in files.values()]


def switch(kind, files, peers):
    """Use the same guarded transaction for activation and explicit rollback."""
    before = snapshot(kind)
    require(peer_manifest() == peers)
    service = BACKEND if kind == 'backend' else WEB
    reloading = False

    def install(entries):
        if kind == 'web' and entries[UNITS / WEB] is None:
            execute('systemctl', 'disable', '--now', WEB)
        for path, item in entries.items():
            if item is None:
                path.unlink(missing_ok=True)
            else:
                atomic(path, *item)

    def activate(entries):
        nonlocal reloading
        if kind == 'nginx':
            execute('nginx', '-t')
            require(peer_manifest() == peers)
            reloading = True
            execute('systemctl', 'reload', 'nginx')
        else:
            execute('systemctl', 'daemon-reload')
            if kind == 'web':
                if not entries[UNITS / WEB]:
                    return
                execute('systemctl', 'enable', WEB)
            restart(service, legacy=kind == 'backend' and not entries[OVERRIDE])
        require(peer_manifest() == peers)

    try:
        install(files)
        activate(files)
    except BaseException:
        stage('restoring')
        install(before)
        if kind == 'nginx':
            execute('nginx', '-t')
            if reloading:
                execute('systemctl', 'reload', 'nginx')
        else:
            activate(before)
        stage('restored')
        raise


def publish(kind, release, files):
    folder = record(release)
    peers = json.loads((folder / 'sites.json').read_text())
    old = snapshot(kind)
    metadata = []
    for path, item in old.items():
        metadata.append(item[1:] if item else None)
        if item:
            (folder / path.name).write_bytes(item[0])
    manifest = dict(kind=kind, metadata=metadata, before=fingerprints(old), after=fingerprints(files))
    (folder / 'rollback.json').write_text(json.dumps(manifest))
    stage('activating')
    switch(kind, files, peers)


def rollback(release):
    require(re.fullmatch(RELEASE_ID, release))
    folder = BACKUPS / release
    require(folder.resolve() == folder and folder.stat().st_uid == os.geteuid() and not folder.stat().st_mode & 0o077)
    manifest = json.loads((folder / 'rollback.json').read_text())
    kind = manifest['kind']
    require(fingerprints(snapshot(kind)) == manifest['after'], 'Current release has changed')
    old = {}
    for path, info in zip(service_files(kind), manifest['metadata']):
        old[path] = ((folder / path.name).read_bytes(), *info) if info else None
    require(fingerprints(old) == manifest['before'])
    switch(kind, old, json.loads((folder / 'sites.json').read_text()))


def apply_nginx(request):
    data = request['candidate'].encode()
    for service in (BACKEND, WEB):
        probe(service)
    # A separate test first catches local errors without touching the live file.
    with tempfile.NamedTemporaryFile() as candidate:
        candidate.write(b'include /etc/nginx/modules-enabled/*.conf;\nevents {}\nhttp {\n' + data + b'\n}\n')
        candidate.flush()
        execute('nginx', '-t', '-c', candidate.name)
    require(digest(VHOST) == request['original'], 'Vhost changed during rendering')
    info = VHOST.stat()
    publish('nginx', request['release'], {VHOST: (data, stat.S_IMODE(info.st_mode), (info.st_uid, info.st_gid))})


def deploy(app, request, current, archive):
    node, release = request['node'], request['release']
    original = ENV.read_bytes()
    require(parse_env(original.decode()) == current)
    if app == 'backend':
        stage('merging-iam')
        merged = merge_backend(original.decode(), request['iam'])
        settings = parse_env(merged)
        relay = parse_env(RELAY.read_text())
        require(all(k.startswith('PAID_RABBIT_') for k in relay))
        settings.update(relay, WOO_MOBILE_ENABLED='true')
    else:
        settings = web_settings(current, parse_env((ROOT / 'apps/storefront/.env').read_text()))
    stage('building')
    cwd = build(app, release, node, archive, settings)
    require(ENV.read_bytes() == original)
    config = (unit(app, cwd, node).encode(), 0o644, (os.geteuid(), os.getegid()))
    if app == 'backend':
        require(parse_env(RELAY.read_text()) == relay)
        publish(app, release, {ENV: (merged.encode(), 0o600, identity()), OVERRIDE: config})
    else:
        write_cookie()
        publish(app, release, {UNITS / WEB: config})


def dispatch(request, archive):
    action, release = request['action'], request['release']
    require(re.fullmatch(RELEASE_ID, release))
    validate_node_bin(request['node'])
    os.umask(0o077)
    fd = os.open(ROOT, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW)
    try:
        fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
        stage('validating')
        current = target()
        stage(action)
        if action == 'preflight-only':
            require(digest(VHOST) == request['original'])
            stage('iam-configured' if all(current.get(k) for k in IAM_KEYS) else 'iam-required')
            stage('runtime-present' if (Path(request['node']) / 'node').is_file() else 'runtime-missing')
            stage('swap-active' if str(SWAP) in SWAPS.read_text() else 'swap-missing')
        elif action == 'prepare-runtime':
            prepare_runtime(request['node'])
        elif action == 'backup-only':
            full_backup(release)
        elif action in ('deploy-backend', 'deploy-web'):
            require(archive and hashlib.sha256(archive).hexdigest() == request['sha256'])
            deploy(action.split('-')[1], request, current, archive)
        elif action == 'apply-nginx':
            apply_nginx(request)
        elif action == 'rollback':
            rollback(release)
        else:
            raise ValueError('Unknown action')
    finally:
        os.close(fd)


if __name__ == '__main__':
    try:
        dispatch(json.loads(sys.stdin.buffer.readline()), sys.stdin.buffer.read())
    except BaseException:
        sys.exit(1)
