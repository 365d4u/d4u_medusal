"""Offline tests for GitHub Actions. No credentials or production requests."""
import os
from pathlib import Path
import runpy
import unittest
from unittest.mock import Mock, patch

guard = runpy.run_path(str(Path(__file__).with_name("production_guard.py")))
HEAD = "a" * 40
BASE = "b" * 40


class Guard(unittest.TestCase):
    def setUp(self):
        self.commits = dict.fromkeys(guard["APPS"], BASE)
        self.change = {}
        self.git = Mock(side_effect=lambda *args: self.change.get(args[7], "") if args[0] == "diff" else "")
        self.targets = guard["required_targets"]
        self.patch = patch.dict(self.targets.__globals__, git=self.git)
        self.patch.start()
        self.addCleanup(self.patch.stop)

    def test_reuses_unchanged_services_and_checks_all_ancestors(self):
        self.assertEqual(self.targets(self.commits, HEAD), "verify")
        self.assertEqual([c.args[0] for c in self.git.call_args_list].count("merge-base"), 4)
        self.change.update({"apps/backend": "apps/backend/src/file", "apps/admin": "apps/admin/src/page"})
        self.assertEqual(self.targets(self.commits, HEAD), "backend,admin")
        self.change["apps/web"] = "packages/contracts/src/x.ts"
        self.assertEqual(self.targets(self.commits, HEAD), "backend,web,admin")

    def test_rejects_unsupported_targets_and_migrations(self):
        for name in ("apps/storefront/src/x", "apps/backend/src/migrations/change.ts", "apps/backend/DDL.sql"):
            self.change.clear()
            self.change["/".join(name.split("/")[:2])] = name
            with self.assertRaises(SystemExit):
                self.targets(self.commits, HEAD)
            self.assertEqual(self.targets(self.commits, HEAD, verify_only=True), "verify")

    def test_only_exact_previously_applied_migrations_may_ship(self):
        path = "apps/backend/src/modules/example/migrations/Migration20261223050600.ts"
        self.change["apps/backend"] = path

        def git(*args):
            if args[0] == "diff":
                return self.change.get(args[7], "")
            return "f"*40 if args[0] == "rev-parse" else ""

        self.git.side_effect = git
        with patch.dict(os.environ, MEDUSA_APPLIED_MIGRATIONS_SHA256="6c12289966458a3f09486c10fe928de6d85ab473d4b89a408cbfd20ba8a85412"):
            self.assertEqual(self.targets(self.commits, HEAD), "backend")
            self.change["apps/backend"] = path.replace("50600", "50601")
            with self.assertRaises(SystemExit):
                self.targets(self.commits, HEAD)
            self.change["apps/backend"] = path
            self.git.side_effect = lambda *args: "exists" if args[0] == "ls-tree" else git(*args)
            with self.assertRaises(SystemExit):
                self.targets(self.commits, HEAD)

    def test_rejects_moved_main_or_dirty_checkout(self):
        check = guard["check_main"]
        tip = f"ref: refs/heads/main\tHEAD\n{HEAD}\tHEAD\n{HEAD}\trefs/heads/main"
        with patch.dict(os.environ, GH_TOKEN="fixture"):
            self.git.side_effect = [HEAD, "", tip]
            check(HEAD)
            for sequence in [[HEAD, "", tip.replace(HEAD, BASE)], [HEAD, "?? x"], [BASE]]:
                self.git.side_effect = sequence
                with self.assertRaises(SystemExit):
                    check(HEAD)


if __name__ == "__main__":
    unittest.main()
