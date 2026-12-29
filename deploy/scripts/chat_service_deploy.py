"""Activate one CI-built chat release as the unprivileged Actions SSH user on 165."""
import fcntl
import hashlib
import json
import os
from pathlib import Path
import re
import subprocess
import sys
import time
from http.client import HTTPConnection, HTTPException

ROOT = Path('/data/d4u_medusal')
UNIT = 'd4u-chat-service.service'


def service(action):
    subprocess.run(['sudo', '-n', '/usr/bin/systemctl', action, UNIT], check=True)


def healthy():
    for _ in range(30):
        conn = HTTPConnection('127.0.0.1', 3410, timeout=2)
        try:
            conn.request('GET', '/health')
            response = conn.getresponse()
            if response.status == 200 and json.loads(response.read(1024)) == {'pg': True, 'redis': True}:
                return True
        except (OSError, HTTPException, ValueError):
            pass
        finally:
            conn.close()
        time.sleep(2)
    return False


def activate(root, release, digest):
    if not re.fullmatch(r'[0-9]{8}-[0-9a-f]{12}-r[0-9]+a[0-9]+', release):
        raise ValueError('Invalid chat release')
    base = root / 'releases' / 'chat-service'
    archive = root / 'actions-stage' / ('chat-' + release) / 'chat-service.tar.gz'
    candidate = base / release
    current = base / 'current'
    link = base / ('.next-' + release)

    def switch(target):
        link.symlink_to(target.name)
        link.replace(current)

    with (base / '.deploy.lock').open('a') as lock:
        fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        previous = current.resolve(strict=True) if current.is_symlink() else None
        if previous and (previous.parent != base.resolve() or not previous.is_dir()):
            raise ValueError('Unexpected current release')
        if current.exists() and not previous:
            raise ValueError('Expected current to be a symlink')
        with archive.open('rb') as source:
            checksum = hashlib.sha256()
            for chunk in iter(lambda: source.read(1024 * 1024), b''):
                checksum.update(chunk)
            if checksum.hexdigest() != digest:
                raise ValueError('Bundle checksum mismatch')
            candidate.mkdir()
            source.seek(0)
            subprocess.run(['tar', '--no-same-owner', '--no-same-permissions', '-xzf', '-'],
                           stdin=source, cwd=candidate, check=True)
        archive.unlink()
        archive.parent.rmdir()
        for entry in ('dist/apps/chat-service/src/index.js', 'dist/apps/chat-service/src/db/schema.sql',
                      'node_modules/graphile-worker/package.json'):
            if not (candidate / entry).is_file():
                raise ValueError('Incomplete chat bundle')
        switch(candidate)
        try:
            service('restart')
            if not healthy():
                raise RuntimeError('Chat failed health check')
        except BaseException:
            if previous:
                switch(previous)
                service('restart')
                if not healthy():
                    raise RuntimeError('Rollback failed health check')
            else:
                current.unlink()
                service('stop')
            raise
        print('Healthy chat release:', release)


if __name__ == '__main__':
    if os.geteuid() == 0:
        raise SystemExit('Run as the unprivileged Actions SSH user')
    os.umask(0o022)
    activate(ROOT, *sys.argv[1:])
