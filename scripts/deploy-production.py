"""Plan a Medusa production update. With no arguments this is read-only.

Use publish for a reviewed update without migrations, or stage, status RELEASE,
activate RELEASE and rollback RELEASE. Offline bootstrap requires --stage-full.
"""
import json, shlex, subprocess, sys, tempfile
from pathlib import Path

ROOT=Path(__file__).resolve().parents[1]
REMOTE='/data/d4u_medusal'
RUNTIME=REMOTE+'/shared/runtime/node-v22.22.2-linux-x64/bin'
def connect():
    import paramiko
    cfg=json.loads((ROOT/'.private/production-deployment.json').read_text(encoding='utf8'))
    client=paramiko.SSHClient();client.load_system_host_keys();client.set_missing_host_key_policy(paramiko.RejectPolicy())
    client.connect(cfg['host'],port=cfg['port'],username=cfg['user'],password=cfg['password'],timeout=30)
    client.get_transport().set_keepalive(30)
    return client,cfg

def run(client,command):
    _,out,err=client.exec_command(command,timeout=900)
    text=out.read().decode();error=err.read().decode()
    if out.channel.recv_exit_status():raise RuntimeError((error+text)[-1500:])
    return text

BACKEND_KEYS = (
    'DATABASE_URL', 'REDIS_URL', 'JWT_SECRET', 'COOKIE_SECRET', 'CUSTOMER_AUTH_OTP_SECRET',
    'BUSINESS_ENVIRONMENT', 'STAFF_ACCESS_ENABLED', 'CUSTOMER_AUTH_TRUSTED_PROXIES',
    'CUSTOM_STOREFRONT_URL', 'STOREFRONT_URL', 'PUBLIC_BACKEND_URL', 'ADMIN_CORS', 'STORE_CORS', 'AUTH_CORS',
    'R2_ENDPOINT', 'R2_BUCKET', 'R2_ACCESS_KEY_ID', 'R2_SECRET_ACCESS_KEY',
    'PAID_SMTP_HOST', 'PAID_SMTP_USER', 'PAID_SMTP_PASSWORD', 'PAID_SMTP_FROM',
)
WEB_KEYS = (
    'APP_ORIGIN', 'MEDUSA_BACKEND_URL', 'MEDUSA_PUBLISHABLE_KEY',
    'NEXT_PUBLIC_MEDUSA_BACKEND_URL', 'NEXT_PUBLIC_MEDUSA_PUBLISHABLE_KEY',
    'STOREFRONT_COOKIE_SECRET', 'NEXT_PUBLIC_SITE_URL', 'R2_UPLOAD_ORIGIN', 'R2_UPLOAD_PATH_PREFIX',
    'NEXT_PUBLIC_R2_UPLOAD_ORIGIN', 'NEXT_PUBLIC_R2_UPLOAD_PATH_PREFIX',
)
BACKEND_ENV = REMOTE + '/apps/backend/.env'
WEB_ENV = REMOTE + '/apps/web/.env.production'


def check_environment(backend, web):
    # This function also runs on the host. Only invalid names leave the host.
    invalid = {k for values, keys in ((backend, BACKEND_KEYS), (web, WEB_KEYS))
               for k in keys if not values.get(k, '').strip()}
    for key, expected in [('BUSINESS_ENVIRONMENT', 'production'), ('STAFF_ACCESS_ENABLED', 'true')]:
        if backend.get(key) != expected:
            invalid.add(key)
    if len(web.get('STOREFRONT_COOKIE_SECRET', '').strip()) < 32:
        invalid.add('STOREFRONT_COOKIE_SECRET')
    origin = backend.get('CUSTOM_STOREFRONT_URL', '').rstrip('/')
    if not origin.startswith('https://') or '/' in origin[8:] or '@' in origin:
        invalid.add('CUSTOM_STOREFRONT_URL')
    for key in ['APP_ORIGIN', 'NEXT_PUBLIC_SITE_URL']:
        if web.get(key, '').rstrip('/') != origin:
            invalid.add(key)
    if web.get('GOOGLE_OAUTH_CLIENT_ID') and web['GOOGLE_OAUTH_CLIENT_ID'] not in [
            v.strip() for v in backend.get('GOOGLE_OAUTH_CLIENT_IDS', '').split(',')]:
        invalid.add('GOOGLE_OAUTH_CLIENT_IDS')
    if invalid:
        raise ValueError(', '.join(sorted(invalid)))


def preflight_command():
    import inspect
    script = f'BACKEND_KEYS={BACKEND_KEYS!r}\nWEB_KEYS={WEB_KEYS!r}\n' + inspect.getsource(check_environment)
    script += """
import shlex, sys
def read(path):
    with open(path) as stream:
        return dict(v.split('=', 1) for v in shlex.split(stream.read(), comments=True) if '=' in v)
try:
    backend, web = map(read, sys.argv[1:])
except Exception:
    sys.exit('Invalid production environment files')
try:
    check_environment(backend, web)
except ValueError as error:
    sys.exit(str(error))
"""
    return 'python3 -c ' + shlex.quote(script) + ' ' + BACKEND_ENV + ' ' + WEB_ENV


def stage_command(release):
    # Install into a new, inactive directory. No live files, service units,
    # database migrations or scheduler state are changed by staging.
    return f"""set -eu
export PATH="{RUNTIME}:$PATH"
cd {release}
tar -xzf source.tar.gz
chown -R d4umedusa:d4umedusa {release}
cd apps/backend
runuser -u d4umedusa -- npm ci --include=dev --no-audit --no-fund
runuser -u d4umedusa -- npm run sync:shared -- --check
runuser -u d4umedusa -- node --env-file={BACKEND_ENV} node_modules/@medusajs/cli/cli.js build
test -s .medusa/server/src/lib/runtime-preflight.js
runuser -u d4umedusa -- node --env-file={BACKEND_ENV} -e 'require("./.medusa/server/src/lib/runtime-preflight").runtimePreflight().catch(e=>{{console.error(e.message); process.exit(1)}})'
cd ../web
runuser -u d4umedusa -- npm ci --include=dev --no-audit --no-fund
runuser -u d4umedusa -- node --env-file={WEB_ENV} node_modules/next/dist/bin/next build
test -s .next/BUILD_ID
"""


def stage_full(commit):
    client, _ = connect()
    try:
        run(client, preflight_command())
        release = REMOTE + '/releases/' + commit
        run(client, 'mkdir -p ' + REMOTE + '/releases && mkdir ' + release)
        with tempfile.TemporaryFile() as archive, client.open_sftp() as sftp:
            subprocess.run(['git', 'archive', '--format=tar.gz', commit, 'apps/backend', 'apps/web',
                            'packages/contracts', 'packages/customization-core'], cwd=ROOT, stdout=archive, check=True)
            archive.seek(0)
            sftp.putfo(archive, release + '/source.tar.gz')
        run(client, stage_command(release))
        print('Staged release ' + commit + '. Migration, activation and routing remain separate.')
    finally:
        client.close()


def release_commit():
    """Only build or activate a clean checkout of the published default branch."""
    def git(*args):
        return subprocess.check_output(['git', *args], cwd=ROOT, text=True).strip()

    if git('branch', '--show-current') != 'main' or git('status', '--porcelain'):
        raise SystemExit('Production requires a clean main checkout.')
    commit = git('rev-parse', 'HEAD')
    remote = git('ls-remote', '--symref', 'origin', 'HEAD', 'refs/heads/main').splitlines()
    if not {'ref: refs/heads/main\tHEAD', commit + '\tHEAD', commit + '\trefs/heads/main'} <= set(remote):
        raise SystemExit('Verify origin HEAD and sync main before publishing.')
    return commit


def main(argv=None):
    args = list(sys.argv[1:] if argv is None else argv) or ['plan']
    action = args[0]
    if args == ['--stage-full']:
        return stage_full(release_commit())
    if action not in ('plan', 'publish', 'stage', 'status', 'activate', 'rollback', '--help', '-h'):
        raise SystemExit(__doc__)
    scripts = Path.home() / '.codex' / 'skills' / 'd4u-medusa-prod-deploy' / 'scripts'
    entry = scripts / 'deploy.py'
    if not entry.is_file():
        raise SystemExit('Install d4u-medusa-prod-deploy on the release workstation. No files uploaded.')
    if action in ('publish', 'stage', 'activate'):
        commit = release_commit()
        if action == 'activate' and (len(args) < 2 or args[1].split('-')[1:2] != [commit[:9]]):
            raise SystemExit('Release ID does not match the verified main commit.')
    return subprocess.call([sys.executable, str(entry), *args], cwd=ROOT)


if __name__ == '__main__':
    sys.exit(main())
