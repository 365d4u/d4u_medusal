"""Offline tests for GitHub Actions. No credentials or production requests."""
import os
from pathlib import Path
import sys
import tempfile
import json
import unittest
from unittest.mock import Mock, patch

sys.path.insert(0, str(Path(__file__).parent))
import production_guard

guard = vars(production_guard)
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

    def test_compatibility_is_preserved_and_migrations_are_reported(self):
        self.change["apps/storefront"] = "apps/storefront/src/x"
        with self.assertRaises(SystemExit):
            self.targets(self.commits, HEAD)
        self.change.clear()
        self.change["apps/backend"] = "apps/backend/src/migrations/change.ts"
        with patch("builtins.print") as log:
            self.assertEqual(self.targets(self.commits, HEAD), "backend")
            self.assertIn("migrations/change.ts", str(log.call_args_list))
        self.assertEqual(self.targets(self.commits, HEAD, verify_only=True), "verify")

    def test_changes_during_upload_and_unselected_components_are_rejected(self):
        base = dict(active="old", services=dict(web="old", backend="old"))
        with tempfile.TemporaryDirectory() as temp, patch.dict(os.environ, RUNNER_TEMP=temp):
            marker = guard["marker_path"]("web")
            marker.parent.mkdir(parents=True)
            marker.write_text(json.dumps("new"))
            args = (base, "web", "new")
            with self.assertRaises(SystemExit):
                guard["compare"]("upload", dict(base, active="other"), *args)
            candidate = dict(active="new", services=dict(web="new", backend="old"))
            guard["compare"]("activate", dict(base, candidate=candidate), *args)
            candidate["services"]["backend"] = "other"
            with self.assertRaises(SystemExit):
                guard["compare"]("activate", dict(base, candidate=candidate), *args)

    def test_workflow_is_independent_of_biz_and_never_runs_sql(self):
        body = (Path(__file__).resolve().parents[1]/".github/workflows/deploy-production.yml").read_text()
        for value in ("biz_plan", "BIZ_PLAN", "MEDUSA_APPLIED_MIGRATIONS_SHA256", "db:migrate", "bizcli.custom365d.com"):
            self.assertNotIn(value, body)
        for value in ("check_baseline upload", "check_baseline activate", "production_inventory.py", "environment: production"):
            self.assertIn(value, body)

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
