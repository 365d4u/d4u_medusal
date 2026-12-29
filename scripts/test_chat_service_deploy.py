import hashlib
import io
from pathlib import Path
import tarfile
import tempfile
import unittest
from unittest.mock import call, patch

from deploy.scripts import chat_service_deploy as deploy


class ChatRelease(unittest.TestCase):
    def setUp(self):
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.root = Path(folder.name)
        self.current = self.root / 'releases/chat-service/current'
        self.current.parent.mkdir(parents=True)
        self.release = '20261229-123456abcdef-r100a1'
        archive = self.root / 'actions-stage' / ('chat-' + self.release) / 'chat-service.tar.gz'
        archive.parent.mkdir(parents=True)
        with tarfile.open(archive, 'w:gz') as bundle:
            for name in ('dist/apps/chat-service/src/index.js', 'dist/apps/chat-service/src/db/schema.sql',
                         'node_modules/graphile-worker/package.json'):
                entry = tarfile.TarInfo(name)
                entry.size = 2
                bundle.addfile(entry, io.BytesIO(b'{}'))
        self.digest = hashlib.sha256(archive.read_bytes()).hexdigest()
        self.service = self.enterContext(patch.object(deploy, 'service'))
        self.healthy = self.enterContext(patch.object(deploy, 'healthy', return_value=True))

    def test_activate(self):
        deploy.activate(self.root, self.release, self.digest)
        self.assertEqual(self.current.resolve().name, self.release)
        self.service.assert_called_once_with('restart')
        self.healthy.assert_called_once()

    def test_validation_before_switch(self):
        for release, digest in [('../bad', self.digest), (self.release, '0' * 64)]:
            with self.assertRaises(ValueError):
                deploy.activate(self.root, release, digest)
        self.assertFalse(self.current.is_symlink())
        self.service.assert_not_called()

    def test_restore_previous(self):
        old = self.current.parent / 'old'
        old.mkdir()
        self.current.symlink_to(old)
        self.healthy.side_effect = [False, True]
        with self.assertRaisesRegex(RuntimeError, 'Chat failed'):
            deploy.activate(self.root, self.release, self.digest)
        self.assertEqual(self.current.resolve(), old.resolve())
        self.assertEqual(self.service.call_args_list, [call('restart'), call('restart')])
        self.assertEqual(self.healthy.call_count, 2)

    def test_first_failure_stops_service(self):
        self.healthy.return_value = False
        with self.assertRaisesRegex(RuntimeError, 'Chat failed'):
            deploy.activate(self.root, self.release, self.digest)
        self.assertFalse(self.current.is_symlink())
        self.assertEqual(self.service.call_args_list, [call('restart'), call('stop')])
