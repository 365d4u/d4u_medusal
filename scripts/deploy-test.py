"""Deploy only the pinned test installation, one operation at a time.

Use --preflight-only, --prepare-runtime and --backup-only before deploying.
--deploy-backend [--commit SHA] accepts the six IAM settings from the process
environment or --iam-env FILE. Only process settings can explicitly supply
STAFF_IAM_BOOTSTRAP_SUPER_ADMIN_SUBJECTS and STAFF_PASSWORD_LOGIN_ENABLED.
Deploy Web separately, then --apply-nginx. --rollback ID undoes that change
only, in reverse deployment order. No imports, migrations or database restores.
"""
import argparse
from datetime import datetime, timezone
import hashlib
import importlib
import io
import json
import os
from pathlib import Path
import re
import secrets
import subprocess
import sys
import tarfile

SCRIPTS = Path(__file__).resolve().parent
ROOT = SCRIPTS.parent
sys.path.insert(0, str(SCRIPTS))
import staging_host as host

HOST, PORT, PG_PORT = '177.3.43.115', 32783, 8432
ACTIONS = ('preflight-only', 'prepare-runtime', 'backup-only', 'deploy-backend', 'deploy-web', 'apply-nginx')
STAGES = {*ACTIONS, 'rollback', 'validating', 'building', 'activating', 'restoring', 'restored',
          'runtime-present', 'runtime-missing', 'swap-active', 'swap-missing', 'npm-ci', 'npm-build',
          'check-shared', 'runtime-preflight', 'iam-configured', 'iam-required', 'merging-iam'}


class Parser(argparse.ArgumentParser):
    def error(self, message):
        # argparse's default error includes arbitrary CLI values.
        self.exit(2, 'Invalid deployment arguments. See --help.\n')


def parse_args(argv=None, nginx_only=False):
    description = 'Validate or switch only the pinned test vhost. Use deploy-test.py for rollback.'
    parser = Parser(description=description if nginx_only else __doc__, allow_abbrev=False)
    group = parser.add_mutually_exclusive_group(required=True)
    for action in (('preflight-only', 'apply-nginx') if nginx_only else ACTIONS):
        group.add_argument('--' + action, dest='action', action='store_const', const=action)
    if not nginx_only:
        group.add_argument('--rollback', metavar='RELEASE_ID')
        parser.add_argument('--iam-env', type=Path)
        parser.add_argument('--commit', default='HEAD')
    parser.add_argument('--ssh-host', default=os.getenv('DEPLOY_SSH_HOST', HOST))
    parser.add_argument('--ssh-port', type=int, default=os.getenv('DEPLOY_SSH_PORT', str(PORT)))
    parser.add_argument('--pg-port', type=int, default=os.getenv('DEPLOY_PG_PORT', str(PG_PORT)))
    parser.add_argument('--ssh-user', default=os.getenv('DEPLOY_SSH_USER', 'root'))
    parser.add_argument('--ssh-key', default=os.getenv('DEPLOY_SSH_KEY'))
    parser.add_argument('--node-bin', default=os.getenv('DEPLOY_NODE_BIN', host.NODE_BIN))
    args = parser.parse_args(argv)
    if getattr(args, 'rollback', None) is not None:
        host.require(re.fullmatch(host.RELEASE_ID, args.rollback), 'Invalid release ID')
        args.action = 'rollback'
    if getattr(args, 'iam_env', None) and args.action != 'deploy-backend':
        parser.error('IAM settings are backend only')
    check_target(args)
    return args


def check_target(args):
    host.require((args.ssh_host, args.ssh_port, args.pg_port) == (HOST, PORT, PG_PORT), 'Wrong test target')
    host.validate_node_bin(args.node_bin)


def connect(args=None):
    # Legacy in-place uploaders must not silently inherit the new target.
    if args is None:
        raise RuntimeError('Legacy deployment disabled. Use deploy-test.py --help.')
    import paramiko
    check_target(args)
    client = paramiko.SSHClient()
    client.load_system_host_keys()
    pinned_hosts = Path.home() / '.ssh' / 'feishu_task_177_3_43_115_known_hosts'
    if pinned_hosts.is_file():
        client.load_host_keys(str(pinned_hosts))
    client.set_missing_host_key_policy(paramiko.RejectPolicy())
    client.connect(HOST, port=PORT, username=args.ssh_user, timeout=20, look_for_keys=True,
                   key_filename=str(Path(args.ssh_key).expanduser()) if args.ssh_key else None,
                   password=os.getenv('DEPLOY_SSH_PASSWORD') or None, allow_agent=True)
    client.get_transport().set_keepalive(30)
    return client


def iam_settings(path):
    source = {}
    if path:
        lines = path.read_text(encoding='utf-8-sig').splitlines()
        source = host.parse_env('\n'.join(line for line in lines if line.partition('=')[0].strip() in host.IAM_KEYS))
    settings = {k: os.environ.get(k, source.get(k, '')) for k in host.IAM_KEYS}
    for key in host.OPTIONAL:
        if key in os.environ:
            settings[key] = os.environ[key]
    for key in ('IAM_REDIRECT_URI', 'STAFF_IAM_LOGOUT_REDIRECT_URI'):
        host.require(os.getenv(key, host.FIXED[key]) == host.FIXED[key], 'Unexpected callback override')
    return settings


def package(app, ref):
    host.require(app in ('backend', 'web'))
    paths = ['apps/' + app, 'packages/contracts']
    if app == 'backend':
        paths.extend(['package.json', 'package-lock.json', 'packages/customization-core'])
    sha = subprocess.check_output(['git', 'rev-parse', '--verify', '--end-of-options', ref + '^{commit}'],
                                  cwd=ROOT, stderr=subprocess.DEVNULL, text=True).strip()
    excludes = [':(exclude,glob)**/' + pattern for pattern in ('.env*', '.env*/**', '.medusa/**', '.next/**')]
    archive = subprocess.check_output(['git', 'archive', '--format=tar.gz', sha, '--', *paths, *excludes],
                                      cwd=ROOT, stderr=subprocess.DEVNULL)
    validate_archive(app, paths, archive)
    return sha, archive


def validate_archive(app, paths, archive):
    with tarfile.open(fileobj=io.BytesIO(archive), mode='r:gz') as tar:
        files = set()
        for member in tar:
            path = Path(member.name)
            host.require(not path.is_absolute() and '..' not in path.parts and (member.isdir() or member.isfile()))
            if member.isfile():
                host.require(any(path.is_relative_to(p) for p in paths)
                             and not set(path.parts).intersection({'.git', '.medusa', '.next', 'node_modules', '.private'})
                             and not any(part.startswith('.env') for part in path.parts)
                             and path.suffix not in ('.key', '.pem', '.log'))
                files.add(path.as_posix())
    host.require(all(f'apps/{app}/{name}' in files for name in ('package.json', 'package-lock.json')))
    host.require('packages/contracts/src/index.ts' in files)
    if app == 'backend':
        host.require({'package.json', 'package-lock.json', 'packages/customization-core/src/index.ts'} <= files)
        for pkg in ('contracts', 'customization-core'):
            host.require(f'apps/backend/src/shared/{pkg}/index.ts' in files)
        host.require(all('apps/backend/src/' + p + '.ts' in files for p in host.WOO_ENTRIES),
                     'Woo Mobile is missing from the selected commit')


def run(client, request, archive=b''):
    # Keep code, settings and source out of argv, shell history and command logs.
    source = (SCRIPTS / 'staging_host.py').read_bytes()
    command = f"""python3 -IB -c 'import sys; exec(sys.stdin.buffer.read({len(source)}))' 2>/dev/null"""
    stdin, stdout, _ = client.exec_command(command, timeout=3600)
    stdin.write(source)
    stdin.write(json.dumps(request).encode() + b'\n')
    if archive:
        stdin.write(archive)
    stdin.flush()
    stdin.channel.shutdown_write()
    for line in stdout:
        name = line.strip()
        if name in STAGES:
            print(name, flush=True)
    if stdout.channel.recv_exit_status():
        raise RuntimeError('Remote operation failed')


def main(argv=None, nginx_only=False):
    try:
        args = parse_args(argv, nginx_only)
        action = args.action
        request = {'action': action, 'node': args.node_bin}
        sha, archive = secrets.token_hex(6), b''
        if action in ('deploy-backend', 'deploy-web'):
            sha, archive = package(action.split('-')[1], args.commit)
            request['sha256'] = hashlib.sha256(archive).hexdigest()
            if action == 'deploy-backend':
                request['iam'] = iam_settings(args.iam_env)
        stamp = datetime.now(timezone.utc).strftime('%Y%m%dT%H%M%SZ')
        release = args.rollback if action == 'rollback' else f'{stamp}-{sha[:12]}-{secrets.token_hex(3)}'
        request['release'] = release
        with connect(args) as client:
            if action in ('apply-nginx', 'preflight-only'):
                with client.open_sftp() as sftp, sftp.file(str(host.VHOST), 'rb') as stream:
                    current = stream.read()
                request['original'] = hashlib.sha256(current).hexdigest()
                candidate = importlib.import_module('configure-nginx').render_test_config(current)
                if action == 'apply-nginx':
                    request['candidate'] = candidate.decode()
            if action not in ('preflight-only', 'prepare-runtime'):
                print('Operation ID', release, flush=True)
            run(client, request, archive)
        print('Completed', action)
    except host.ValidationError as exc:
        print('Deployment stopped. ' + str(exc), file=sys.stderr)
        return 1
    except Exception as exc:
        print('Deployment stopped (' + type(exc).__name__ + '). No command or private output shown.', file=sys.stderr)
        return 1
    return 0


if __name__ == '__main__':
    sys.exit(main())
